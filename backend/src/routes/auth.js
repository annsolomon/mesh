import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { one, q, tx } from '../db/pool.js';
import { send, wrap } from '../lib/http.js';
import { conflict, unauthorized } from '../lib/errors.js';
import { issueRefresh, rotateRefresh, signAccess } from '../auth/tokens.js';
import { rateLimit } from '../lib/ratelimit.js';
import { requireUser } from '../auth/middleware.js';
import { sha256 } from '../lib/crypto.js';
import { audit } from '../lib/audit.js';

export const authRouter = Router();

const handle = z.string().trim().toLowerCase().regex(/^[a-z0-9_]{3,20}$/, '3–20 letters, numbers or _');
const deviceId = z.string().min(8).max(80).optional();

export const publicUser = (u) => ({
  id: u.id, handle: u.handle, name: u.display_name, bio: u.bio, role: u.role,
  verified: u.role === 'VERIFIED' || u.role === 'ADMIN', entityId: u.entity_id ?? null, createdAt: u.created_at,
});

async function session(user, device) {
  return { user: publicUser(user), accessToken: signAccess(user), refreshToken: await issueRefresh(user.id, device) };
}

authRouter.post('/register', rateLimit({ name: 'register', limit: 10, windowSec: 3600, key: (r) => r.ip }), wrap(async (req, res) => {
  const b = z.object({
    handle, displayName: z.string().trim().min(1).max(50), email: z.string().trim().toLowerCase().email(),
    password: z.string().min(8).max(200), deviceId,
  }).parse(req.body);
  if (await one('SELECT 1 FROM users WHERE handle = $1 OR email = $2', [b.handle, b.email])) throw conflict('That handle or email is already taken');
  const user = await one(`INSERT INTO users (handle, display_name, email, password_hash) VALUES ($1,$2,$3,$4) RETURNING *`,
    [b.handle, b.displayName, b.email, await bcrypt.hash(b.password, 11)]);
  if (b.deviceId) await claimDevice(user.id, b.deviceId);
  send(res, await session(user, b.deviceId), 201);
}));

authRouter.post('/login', rateLimit({ name: 'login', limit: 20, windowSec: 900, key: (r) => r.ip }), wrap(async (req, res) => {
  const b = z.object({ login: z.string().trim().toLowerCase().min(3), password: z.string().min(1), deviceId }).parse(req.body);
  const user = await one('SELECT * FROM users WHERE (email = $1 OR handle = $1)', [b.login]);
  if (!user || !(await bcrypt.compare(b.password, user.password_hash))) throw unauthorized('Wrong email/handle or password');
  if (user.suspended_at) throw unauthorized('This account is suspended');
  if (b.deviceId) await claimDevice(user.id, b.deviceId);
  send(res, await session(user, b.deviceId));
}));

authRouter.post('/refresh', rateLimit({ name: 'refresh', limit: 60, windowSec: 900, key: (r) => r.ip }), wrap(async (req, res) => {
  const { refreshToken } = z.object({ refreshToken: z.string().min(10) }).parse(req.body);
  const r = await rotateRefresh(refreshToken);
  if (!r) throw unauthorized('Session expired, sign in again');
  send(res, { user: publicUser(r.user), accessToken: signAccess(r.user), refreshToken: r.refresh });
}));

authRouter.post('/logout', wrap(async (req, res) => {
  const { refreshToken } = z.object({ refreshToken: z.string().min(10) }).parse(req.body);
  await q('UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL', [sha256(refreshToken)]);
  send(res, { ok: true });
}));

authRouter.post('/logout-all', requireUser, wrap(async (req, res) => {
  await q('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [req.user.id]);
  await audit(null, { actorType: 'USER', actorId: req.user.id, action: 'SESSIONS_REVOKED', requestId: req.id });
  send(res, { ok: true });
}));

async function claimDevice(userId, id) {
  // a device registered by nobody (mesh-only so far) is claimed on first sign-in
  await q(`INSERT INTO devices (id, user_id) VALUES ($1,$2)
    ON CONFLICT (id) DO UPDATE SET user_id = COALESCE(devices.user_id, EXCLUDED.user_id), last_seen = now()`, [id, userId]);
}

/** Device key registration — trust on first use, then pinned. */
export const devicesRouter = Router();
devicesRouter.post('/', requireUser, wrap(async (req, res) => {
  const b = z.object({
    deviceId: z.string().min(8).max(80), publicKey: z.string().min(40).max(400).optional(),
    platform: z.string().max(20).default('android'), appVersion: z.string().max(30).default(''),
  }).parse(req.body);
  const out = await tx(async (db) => {
    const d = await db.one('SELECT * FROM devices WHERE id = $1 FOR UPDATE', [b.deviceId]);
    if (d?.user_id && d.user_id !== req.user.id) throw conflict('This device belongs to another account');
    if (d?.public_key && b.publicKey && d.public_key !== b.publicKey) throw conflict('Device key changed — sign out on the old install or contact support');
    return db.one(`INSERT INTO devices (id, user_id, public_key, platform, app_version) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (id) DO UPDATE SET user_id = $2, public_key = COALESCE(devices.public_key, EXCLUDED.public_key),
        platform = EXCLUDED.platform, app_version = EXCLUDED.app_version, last_seen = now()
      RETURNING id, platform, app_version, (public_key IS NOT NULL) AS has_key`, [b.deviceId, req.user.id, b.publicKey ?? null, b.platform, b.appVersion]);
  });
  send(res, out);
}));
