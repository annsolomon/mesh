import { one, q } from '../db/pool.js';
import { sha256 } from '../lib/crypto.js';
import { forbidden, unauthorized } from '../lib/errors.js';
import { verifyAccess } from './tokens.js';

const bearer = (req) => {
  const h = req.get('authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : null;
};

/** Attaches req.user if a valid token is present; never rejects. */
export function optionalUser(req, _res, next) {
  const claims = verifyAccess(bearer(req));
  if (claims) req.user = { id: claims.sub, role: claims.role, handle: claims.handle, entityId: claims.entityId };
  next();
}

export function requireUser(req, _res, next) {
  if (!req.user) return next(unauthorized());
  next();
}

export const requireRole = (...roles) => (req, _res, next) => {
  if (!req.user) return next(unauthorized());
  if (!roles.includes(req.user.role)) return next(forbidden());
  next();
};

/**
 * VERIFIED users must belong to a VERIFIED entity. Role is re-read from the DB
 * (never trusted from the token alone) so suspensions apply immediately.
 */
export async function requireVerifiedEntity(req, _res, next) {
  try {
    if (!req.user) return next(unauthorized());
    const row = await one(`SELECT u.role, u.entity_id, e.status, e.industry, e.name FROM users u
      LEFT JOIN entities e ON e.id = u.entity_id WHERE u.id = $1 AND u.suspended_at IS NULL`, [req.user.id]);
    if (!row || row.role !== 'VERIFIED' || !row.entity_id || row.status !== 'VERIFIED') return next(forbidden('A verified organisation account is required'));
    req.entity = { id: row.entity_id, industry: row.industry, name: row.name };
    next();
  } catch (e) { next(e); }
}

export async function requireAdmin(req, _res, next) {
  try {
    if (!req.user) return next(unauthorized());
    const row = await one('SELECT role FROM users WHERE id = $1 AND suspended_at IS NULL', [req.user.id]);
    if (row?.role !== 'ADMIN') return next(forbidden('Admin access required'));
    next();
  } catch (e) { next(e); }
}

/** Agent Connect: Bearer nxa_… access tokens issued by /oauth/token. */
export async function requireAgent(req, _res, next) {
  try {
    const token = bearer(req);
    if (!token?.startsWith('nxa_')) return next(unauthorized('Agent access token required'));
    const row = await one(`
      SELECT t.scopes, a.id AS app_id, a.kind, a.entity_id, a.name, a.status, COALESCE(a.industry, e.industry) AS industry, e.status AS entity_status
      FROM agent_tokens t JOIN agent_apps a ON a.id = t.app_id LEFT JOIN entities e ON e.id = a.entity_id
      WHERE t.token_hash = $1 AND t.expires_at > now()`, [sha256(token)]);
    if (!row || row.status !== 'ACTIVE') return next(unauthorized('Token is invalid or expired'));
    if (row.kind === 'AGENT' && row.entity_status !== 'VERIFIED') return next(forbidden('The organisation behind this agent is not verified'));
    req.agent = { appId: row.app_id, kind: row.kind, entityId: row.entity_id, industry: row.industry, name: row.name, scopes: row.scopes };
    q('UPDATE agent_apps SET last_seen_at = now() WHERE id = $1', [row.app_id]).catch(() => {});
    next();
  } catch (e) { next(e); }
}

export const requireScope = (scope) => (req, _res, next) => {
  if (!req.agent?.scopes.includes(scope)) return next(forbidden(`Missing scope ${scope}`));
  next();
};
