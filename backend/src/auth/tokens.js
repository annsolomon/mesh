import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { one, q } from '../db/pool.js';

export function signAccess(user) {
  return jwt.sign(
    { sub: user.id, role: user.role, handle: user.handle, entityId: user.entity_id ?? null },
    config.jwtSecret,
    { expiresIn: config.accessTtlSec, issuer: 'nexa', audience: 'nexa-app' },
  );
}

export function verifyAccess(token) {
  if (!token) return null;
  try { return jwt.verify(token, config.jwtSecret, { issuer: 'nexa', audience: 'nexa-app' }); } catch { return null; }
}

export async function issueRefresh(userId, deviceId) {
  const token = randomToken('nxr_');
  await q(`INSERT INTO refresh_tokens (user_id, token_hash, device_id, expires_at)
    VALUES ($1,$2,$3, now() + make_interval(days => $4))`, [userId, sha256(token), deviceId ?? null, config.refreshTtlDays]);
  return token;
}

/** Rotating refresh: the old token is revoked on use; reuse of a revoked token revokes the whole family. */
export async function rotateRefresh(token) {
  const row = await one('SELECT * FROM refresh_tokens WHERE token_hash = $1', [sha256(String(token))]);
  if (!row) return null;
  if (row.revoked_at || new Date(row.expires_at) < new Date()) {
    if (row.revoked_at) await q('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [row.user_id]);
    return null;
  }
  await q('UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1', [row.id]);
  const user = await one('SELECT * FROM users WHERE id = $1 AND suspended_at IS NULL', [row.user_id]);
  if (!user) return null;
  return { user, refresh: await issueRefresh(user.id, row.device_id) };
}
