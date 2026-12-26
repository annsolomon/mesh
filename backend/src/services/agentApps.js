import bcrypt from 'bcryptjs';
import { randomToken } from '../lib/crypto.js';
import { badRequest, notFound, unprocessable } from '../lib/errors.js';
import { WEBHOOK_EVENTS } from '../realtime/bus.js';
import { audit } from '../lib/audit.js';

import { AGENT_SCOPES, INDUSTRIES, INDUSTRY_SCOPES, SCOPES_BY_KIND, SUPREME_SCOPES } from './levels.js';

export { AGENT_SCOPES, INDUSTRY_SCOPES, SUPREME_SCOPES };
const PREFIX = { AGENT: 'nxc_', INDUSTRY: 'nxi_', SUPREME: 'nxs_' };
const ACTOR = { AGENT: 'ENTITY', INDUSTRY: 'ADMIN', SUPREME: 'ADMIN' };

export const shapeApp = (a) => ({
  id: a.id, kind: a.kind, name: a.name, industry: a.industry ?? null, clientId: a.client_id, scopes: a.scopes, status: a.status,
  webhookUrl: a.webhook_url, webhookEvents: a.webhook_events, queryUrl: a.query_url ?? null,
  hasWebhookSecret: Boolean(a.webhook_secret), lastSeenAt: a.last_seen_at, createdAt: a.created_at,
});

/** Credentials are shown exactly once; only hashes are stored (webhook secret is needed for HMAC so it is stored). */
export async function createApp(db, { kind, entityId = null, industry = null, ownerId, name, scopes, requestId }) {
  const allowed = SCOPES_BY_KIND[kind];
  if (!allowed) throw badRequest(`Unknown app kind ${kind}`);
  if (kind === 'INDUSTRY' && !INDUSTRIES.includes(industry)) throw badRequest('Industry apps need an industry');
  if (kind !== 'INDUSTRY') industry = null;
  const bad = scopes.filter((s) => !allowed.includes(s));
  if (bad.length) throw badRequest(`Scopes not allowed for ${kind.toLowerCase()} apps: ${bad.join(', ')}`);
  const clientId = randomToken(PREFIX[kind], 12);
  const clientSecret = randomToken('nxk_', 32);
  const webhookSecret = randomToken('whsec_', 24);
  const app = await db.one(`INSERT INTO agent_apps (kind, entity_id, industry, owner_id, name, client_id, client_secret_hash, scopes, webhook_secret)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`, [kind, entityId, industry, ownerId, name, clientId, await bcrypt.hash(clientSecret, 10), scopes, webhookSecret]);
  await audit(db, { actorType: ACTOR[kind], actorId: ownerId, action: 'AGENT_APP_CREATED', target: app.id, meta: { kind, industry, scopes }, requestId });
  return { app: shapeApp(app), credentials: { clientId, clientSecret, webhookSecret } };
}

// Organisations manage their own agents; admins manage Supreme and Industry apps.
const scopeClause = (scope) => (scope.entityId ? "AND entity_id = $2 AND kind = 'AGENT'" : "AND kind IN ('SUPREME','INDUSTRY')");

export async function rotateSecret(db, id, scope) {
  const app = await db.one(`SELECT * FROM agent_apps WHERE id = $1 ${scopeClause(scope)} AND status <> 'REVOKED'`, scope.entityId ? [id, scope.entityId] : [id]);
  if (!app) throw notFound('App not found');
  const clientSecret = randomToken('nxk_', 32);
  await db.q('UPDATE agent_apps SET client_secret_hash = $2 WHERE id = $1', [id, await bcrypt.hash(clientSecret, 10)]);
  await db.q('DELETE FROM agent_tokens WHERE app_id = $1', [id]);   // existing tokens die with the old secret
  await audit(db, { actorType: scope.entityId ? 'ENTITY' : 'ADMIN', actorId: scope.userId, action: 'AGENT_SECRET_ROTATED', target: id, requestId: scope.requestId });
  return { clientId: app.client_id, clientSecret };
}

export async function updateWebhook(db, id, patch, scope) {
  const app = await db.one(`SELECT * FROM agent_apps WHERE id = $1 ${scopeClause(scope)}`, scope.entityId ? [id, scope.entityId] : [id]);
  if (!app) throw notFound('App not found');
  if (app.status === 'REVOKED') throw unprocessable('This app was revoked. Create a new app instead.');
  const events = patch.webhookEvents?.filter((e) => WEBHOOK_EVENTS.includes(e));
  const updated = await db.one(`UPDATE agent_apps SET
      webhook_url = CASE WHEN $2::boolean THEN $3 ELSE webhook_url END,
      webhook_events = COALESCE($4, webhook_events),
      status = COALESCE($5, status),
      query_url = CASE WHEN $6::boolean THEN $7 ELSE query_url END
    WHERE id = $1 RETURNING *`,
    [id, patch.webhookUrl !== undefined, patch.webhookUrl ?? null, events ?? null, patch.status ?? null,
      patch.queryUrl !== undefined, patch.queryUrl ?? null]);
  if (patch.status === 'REVOKED') {
    await db.q('DELETE FROM agent_tokens WHERE app_id = $1', [id]);
    await db.q(`UPDATE webhook_deliveries SET status = 'DEAD', last_error = 'app revoked' WHERE app_id = $1 AND status = 'PENDING'`, [id]);
  }
  await audit(db, { actorType: scope.entityId ? 'ENTITY' : 'ADMIN', actorId: scope.userId, action: 'AGENT_APP_UPDATED', target: id, meta: { status: patch.status, webhook: Boolean(patch.webhookUrl) }, requestId: scope.requestId });
  return shapeApp(updated);
}
