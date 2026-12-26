// Central config. Every value is overridable by env; defaults are for local/Codespaces dev only.
const env = process.env;
const isProd = env.NODE_ENV === 'production';

function required(name, devDefault) {
  const v = env[name];
  if (v) return v;
  if (isProd) throw new Error(`Missing required env ${name}`);
  return devDefault;
}

const jwtSecret = required('JWT_SECRET', 'dev-only-change-me-dev-only-change-me');
if (isProd && jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters in production');

export const config = {
  env: env.NODE_ENV || 'development',
  isProd,
  port: Number(env.PORT || 8080),
  databaseUrl: required('DATABASE_URL', 'postgres://nexa:nexa@localhost:5432/nexa'),
  redisUrl: env.REDIS_URL || '',                      // empty = run without Redis (degraded, in-memory rate limits)
  jwtSecret,
  accessTtlSec: Number(env.ACCESS_TTL_SEC || 15 * 60),
  refreshTtlDays: Number(env.REFRESH_TTL_DAYS || 30),
  agentTokenTtlSec: Number(env.AGENT_TOKEN_TTL_SEC || 60 * 60),
  corsOrigins: (env.CORS_ORIGINS || '*').split(',').map((s) => s.trim()),
  uploadDir: env.UPLOAD_DIR || new URL('../uploads/', import.meta.url).pathname,
  publicBaseUrl: env.PUBLIC_BASE_URL || '',            // used to build absolute media URLs
  // civic loop policy
  reopenPolicy: env.REOPEN_POLICY || 'recommend',      // 'recommend' | 'auto'
  reopenNoThreshold: Number(env.REOPEN_NO_THRESHOLD || 3),
  clusterRadiusKm: Number(env.CLUSTER_RADIUS_KM || 3),
  clusterWindowHours: Number(env.CLUSTER_WINDOW_HOURS || 72),
  unheardAfterHours: Number(env.UNHEARD_AFTER_HOURS || 24),
  // industry intelligence (level 2)
  industryOrgCapacity: Number(env.INDUSTRY_ORG_CAPACITY || 10),      // open cases one organisation can carry (demand/supply gap)
  recurringWindowDays: Number(env.RECURRING_WINDOW_DAYS || 90),      // same place, same industry, ≥2 cases → recurring
  similarityThreshold: Number(env.SIMILARITY_THRESHOLD || 0.3),      // TF-IDF cosine for "similar open cases"
  // simulator: on in development, off in production unless SIMULATOR=1 (it writes simulated data)
  simulator: env.SIMULATOR ? env.SIMULATOR === '1' : !isProd,
  // how long Ask Supreme waits for a connected Supreme AI (an LLM can take a while)
  supremeQueryTimeoutMs: Number(env.SUPREME_QUERY_TIMEOUT_MS || 60000),
  // Supreme accountability: how often the response audit runs and briefs go to every account (0 = off)
  auditIntervalMinutes: Number(env.AUDIT_INTERVAL_MINUTES ?? 30),
  briefIntervalHours: Number(env.BRIEF_INTERVAL_HOURS ?? 24),
  // the Industry portal for accounts: same API, its own port and interface (0 = only on the main port at /industry/)
  portalPort: Number(env.INDUSTRY_PORTAL_PORT ?? 8081),
  webhookMaxAttempts: Number(env.WEBHOOK_MAX_ATTEMPTS || 8),
  disableWorkers: env.DISABLE_WORKERS === '1',
  // agent webhook/query targets on private networks: allowed in dev, blocked in production unless opted in
  allowPrivateTargets: env.ALLOW_PRIVATE_TARGETS ? env.ALLOW_PRIVATE_TARGETS === '1' : !isProd,
  // optional bootstrap admin (created on first boot if no admin exists)
  bootstrapAdminEmail: env.ADMIN_EMAIL || 'admin@nexa.local',
  bootstrapAdminPassword: env.ADMIN_PASSWORD || (isProd ? '' : 'nexa-admin-123'),
};
