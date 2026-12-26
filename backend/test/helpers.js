import { randomUUID } from 'node:crypto';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { one, pool, q } from '../src/db/pool.js';
import { signAccess } from '../src/auth/tokens.js';

if (!/_test\b/.test(process.env.DATABASE_URL ?? '')) {
  throw new Error('Refusing to run: DATABASE_URL must point at a *_test database (use `npm test`).');
}

export const app = createApp();
export const api = () => request(app);
export const uuid = () => randomUUID();

export async function resetDb() {
  await q('DROP SCHEMA IF EXISTS public CASCADE');
  await q('CREATE SCHEMA public');
  await migrate({ log: () => {} });
}

let n = 0;
const HASH = bcrypt.hashSync('password123', 4);
export async function makeUser({ role = 'USER', entityId = null, handle } = {}) {
  n += 1;
  const h = handle ?? `u${n}_${Math.random().toString(36).slice(2, 7)}`;
  const u = await one(`INSERT INTO users (handle, display_name, email, password_hash, role, entity_id)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
  [h, h.toUpperCase(), `${h}@test.local`, HASH, role, entityId]);
  return { ...u, token: signAccess(u), auth: { authorization: `Bearer ${signAccess(u)}` } };
}

/** A verified organisation with an operator account. */
export async function makeOrg(industry = 'INFRASTRUCTURE', name = `Org ${industry}`) {
  const owner = await makeUser();
  const e = await one(`INSERT INTO entities (name, industry, status, owner_id, verified_at) VALUES ($1,$2,'VERIFIED',$3,now()) RETURNING *`, [name, industry, owner.id]);
  await q(`UPDATE users SET role = 'VERIFIED', entity_id = $1 WHERE id = $2`, [e.id, owner.id]);
  const op = await one('SELECT * FROM users WHERE id = $1', [owner.id]);
  return { entity: e, op: { ...op, auth: { authorization: `Bearer ${signAccess(op)}` } } };
}

export const ok = (res, status = 200) => {
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data;
};

export async function post(user, content, extra = {}) {
  const id = uuid();
  ok(await api().post('/api/v1/posts').set(user.auth).send({ id, content, ...extra }), 201);
  return id;
}

export async function signal(user, extra = {}) {
  return ok(await api().post('/api/v1/signals').set(user.auth).send({
    id: uuid(), category: 'INFRASTRUCTURE', severity: 'HIGH', title: 'Bridge damaged', place: 'Lower Crossing',
    lat: 10.0889, lng: 77.0595, ...extra,
  }), 201);
}

export const close = () => pool.end();
