import { Router } from 'express';
import { one } from '../db/pool.js';
import { config } from '../config.js';
import { getRedis, redisState } from '../lib/redis.js';
import { LENS_VERSION } from '../intelligence/lens.js';
import { SUPREME_ENGINE } from '../intelligence/supreme.js';
import { openapi } from '../openapi.js';

const started = Date.now();

async function timed(fn) {
  const t = Date.now();
  try { await fn(); return { status: 'HEALTHY', latencyMs: Date.now() - t }; } catch (e) { return { status: 'UNAVAILABLE', latencyMs: Date.now() - t, reason: 'check failed' }; }
}

/** Deep health for the admin console. Never exposes hosts, credentials or env. */
export async function health() {
  const db = await timed(() => one('SELECT 1'));
  const redis = !config.redisUrl
    ? { status: 'DISABLED', reason: 'running without Redis (in-memory limits)' }
    : redisState.healthy ? await timed(() => getRedis().ping()) : { status: 'DEGRADED', reason: 'unreachable, using fallbacks' };
  const hooks = await one(`SELECT count(*) FILTER (WHERE status='PENDING')::int AS pending, count(*) FILTER (WHERE status='DEAD')::int AS dead,
    count(*) FILTER (WHERE status='DELIVERED' AND created_at > now() - interval '1 hour')::int AS delivered_1h FROM webhook_deliveries`).catch(() => null);
  const agents = await one(`SELECT count(*) FILTER (WHERE status='ACTIVE')::int AS active,
    count(*) FILTER (WHERE status='ACTIVE' AND last_seen_at > now() - interval '15 minutes')::int AS seen_15m FROM agent_apps`).catch(() => null);
  const services = {
    api: { status: 'HEALTHY', uptimeSec: Math.round((Date.now() - started) / 1000) },
    database: db,
    redis,
    webhooks: hooks ? { status: hooks.dead > 0 ? 'DEGRADED' : 'HEALTHY', ...hooks } : { status: 'UNKNOWN' },
    agents: agents ? { status: 'HEALTHY', ...agents } : { status: 'UNKNOWN' },
    intelligence: { status: 'HEALTHY', lens: LENS_VERSION, supreme: SUPREME_ENGINE },
  };
  const overall = db.status !== 'HEALTHY' ? 'UNAVAILABLE' : Object.values(services).some((s) => s.status === 'DEGRADED') ? 'DEGRADED' : 'HEALTHY';
  return { overall, version: process.env.npm_package_version || '0.2.0', env: config.env, services, checkedAt: new Date().toISOString() };
}

export const systemRouter = Router();
systemRouter.get('/health', (_req, res) => res.json({ status: 'ok' }));          // liveness
systemRouter.get('/ready', async (_req, res) => {                              // readiness
  const h = await health();
  res.status(h.services.database.status === 'HEALTHY' ? 200 : 503).json({ status: h.overall, database: h.services.database.status, redis: h.services.redis.status });
});
systemRouter.get('/api/v1/openapi.json', (_req, res) => res.json(openapi));
