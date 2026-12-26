import { Router } from 'express';
import { z } from 'zod';
import { many, one, q, tx } from '../db/pool.js';
import { decodeCursor, encodeCursor, send, wrap } from '../lib/http.js';
import { notFound, unprocessable } from '../lib/errors.js';
import { requireAdmin, requireUser } from '../auth/middleware.js';
import { audit } from '../lib/audit.js';
import { CASE_FIELDS, postEntityUpdate, routeCase, shapeCase, transition } from '../services/cases.js';
import { decide, shapeRec } from '../services/recommendations.js';
import { pulse, responsiveness } from '../intelligence/pulse.js';
import { ask } from '../intelligence/supreme.js';
import { createApp, rotateSecret, shapeApp, INDUSTRY_SCOPES, SUPREME_SCOPES, updateWebhook } from '../services/agentApps.js';
import { LEVELS } from '../services/levels.js';
import { industryIntelligence, systemIntelligence } from '../intelligence/industry.js';
import { manifest } from '../intelligence/sweep.js';
import { commandCenter } from '../intelligence/command.js';
import * as acct from '../services/accountability.js';
import { explore, matching, toCsv } from '../intelligence/data.js';
import { publish } from '../realtime/bus.js';
import { notify } from '../services/notify.js';
import { publicUser } from './auth.js';
import { health } from './system.js';
import { rateLimit } from '../lib/ratelimit.js';
import { INDUSTRIES } from '../intelligence/lens.js';
import { POST_SELECT, shapePost } from '../services/posts.js';

export const adminRouter = Router();
adminRouter.use(requireUser, requireAdmin);
const actor = (req) => ({ type: 'ADMIN', role: 'ADMIN', userId: req.user.id, label: 'NEXA Admin', requestId: req.id });

adminRouter.get('/command', rateLimit({ name: 'command', limit: 60, windowSec: 60 }), wrap(async (_req, res) => {
  send(res, await commandCenter());
}));

adminRouter.get('/overview', wrap(async (req, res) => {
  const { window = '7d' } = z.object({ window: z.enum(['24h', '7d', '30d']).optional() }).parse(req.query);
  const [p, r, counts, sys] = await Promise.all([
    pulse({ window }), responsiveness(),
    one(`SELECT
      (SELECT count(*) FROM users)::int AS users,
      (SELECT count(*) FROM users WHERE role = 'VERIFIED')::int AS verified_users,
      (SELECT count(*) FROM entities WHERE status = 'PENDING')::int AS pending_entities,
      (SELECT count(*) FROM entities WHERE status = 'VERIFIED')::int AS verified_entities,
      (SELECT count(*) FROM posts WHERE created_at > now() - interval '24 hours')::int AS posts_24h,
      (SELECT count(*) FROM posts WHERE via_mesh AND created_at > now() - interval '24 hours')::int AS mesh_posts_24h,
      (SELECT count(*) FROM signals WHERE created_at > now() - interval '24 hours')::int AS signals_24h,
      (SELECT count(*) FROM cases WHERE status = 'DETECTED')::int AS cases_unrouted,
      (SELECT count(*) FROM cases WHERE status NOT IN ('CLOSED','RESOLVED'))::int AS cases_open,
      (SELECT count(*) FROM recommendations WHERE status = 'PENDING')::int AS pending_recommendations,
      (SELECT count(*) FROM devices WHERE last_seen > now() - interval '24 hours')::int AS active_devices,
      (SELECT count(*) FROM agent_apps WHERE status = 'ACTIVE')::int AS agents_active,
      (SELECT count(*) FROM webhook_deliveries WHERE status = 'DEAD')::int AS webhooks_dead`),
    health(),
  ]);
  send(res, { counts, pulse: p, responsiveness: r, system: sys });
}));

adminRouter.post('/supreme/query', rateLimit({ name: 'supreme', limit: 30, windowSec: 60 }), wrap(async (req, res) => {
  const { question } = z.object({ question: z.string().trim().min(2).max(500) }).parse(req.body);
  const out = await ask(question);
  await audit(null, { actorType: 'ADMIN', actorId: req.user.id, action: 'SUPREME_QUERY', meta: { engine: out.engine, sources: out.sources.length }, requestId: req.id });
  send(res, out);
}));

// ── people & organisations ──────────────────────────────────────────
adminRouter.get('/users', wrap(async (req, res) => {
  const { q: term = '' } = z.object({ q: z.string().max(80).optional() }).parse(req.query);
  const rows = await many(`SELECT u.*, e.name AS entity_name,
      (SELECT count(*) FROM posts p WHERE p.author_id = u.id)::int AS posts
    FROM users u LEFT JOIN entities e ON e.id = u.entity_id
    WHERE ($1 = '' OR u.handle ILIKE $2 OR u.display_name ILIKE $2 OR u.email ILIKE $2)
    ORDER BY u.created_at DESC LIMIT 100`, [term, `%${term}%`]);
  send(res, { items: rows.map((u) => ({ ...publicUser(u), email: u.email, entityName: u.entity_name, posts: u.posts, suspended: Boolean(u.suspended_at), isDemo: u.is_demo })) });
}));

adminRouter.patch('/users/:id', wrap(async (req, res) => {
  const b = z.object({ role: z.enum(['USER', 'ADMIN']).optional(), suspended: z.boolean().optional() }).parse(req.body);
  if (req.params.id === req.user.id) throw unprocessable("You can't change your own admin account here");
  const u = await tx(async (db) => {
    const row = await db.one(`UPDATE users SET
        role = CASE WHEN $2::text IS NULL THEN role WHEN role = 'VERIFIED' AND $2 = 'USER' THEN 'USER' ELSE $2 END,
        entity_id = CASE WHEN $2 = 'USER' THEN NULL ELSE entity_id END,
        suspended_at = CASE WHEN $3::boolean IS NULL THEN suspended_at WHEN $3 THEN COALESCE(suspended_at, now()) ELSE NULL END
      WHERE id = $1 RETURNING *`, [req.params.id, b.role ?? null, b.suspended ?? null]);
    if (!row) throw notFound();
    if (b.suspended) await db.q('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [row.id]);
    await audit(db, { actorType: 'ADMIN', actorId: req.user.id, action: 'USER_UPDATED', target: row.id, meta: b, requestId: req.id });
    return row;
  });
  send(res, publicUser(u));
}));

adminRouter.get('/entities', wrap(async (req, res) => {
  const { status } = z.object({ status: z.enum(['PENDING', 'VERIFIED', 'REJECTED', 'SUSPENDED']).optional() }).parse(req.query);
  const rows = await many(`SELECT e.*, u.handle AS owner_handle, u.display_name AS owner_name, u.email AS owner_email,
      (SELECT count(*) FROM cases c WHERE c.entity_id = e.id)::int AS cases
    FROM entities e JOIN users u ON u.id = e.owner_id WHERE ($1::text IS NULL OR e.status = $1) ORDER BY e.created_at DESC LIMIT 200`, [status ?? null]);
  send(res, { items: rows });
}));

adminRouter.post('/entities/:id/review', wrap(async (req, res) => {
  const b = z.object({ decision: z.enum(['VERIFY', 'REJECT', 'SUSPEND', 'REINSTATE']), note: z.string().max(300).default('') }).parse(req.body);
  const out = await tx(async (db) => {
    const e = await db.one('SELECT * FROM entities WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!e) throw notFound();
    const next = { VERIFY: 'VERIFIED', REJECT: 'REJECTED', SUSPEND: 'SUSPENDED', REINSTATE: 'VERIFIED' }[b.decision];
    const allowed = { VERIFY: ['PENDING', 'REJECTED'], REJECT: ['PENDING'], SUSPEND: ['VERIFIED'], REINSTATE: ['SUSPENDED'] }[b.decision];
    if (!allowed.includes(e.status)) throw unprocessable(`Can't ${b.decision.toLowerCase()} an organisation that is ${e.status.toLowerCase()}`);
    const row = await db.one(`UPDATE entities SET status = $2, review_note = $3, verified_at = CASE WHEN $2 = 'VERIFIED' THEN COALESCE(verified_at, now()) ELSE verified_at END
      WHERE id = $1 RETURNING *`, [e.id, next, b.note]);
    if (next === 'VERIFIED') {
      await db.q(`UPDATE users SET role = 'VERIFIED', entity_id = $2 WHERE id = $1 AND role <> 'ADMIN'`, [e.owner_id, e.id]);
      await db.q(`UPDATE users SET entity_id = $2 WHERE id = $1 AND role = 'ADMIN'`, [e.owner_id, e.id]);
      await publish(db, 'entity.verified', { id: e.id, name: e.name, industry: e.industry }, { live: { audience: 'admin' } });
    } else {
      await db.q(`UPDATE users SET role = CASE WHEN role = 'VERIFIED' THEN 'USER' ELSE role END WHERE id = $1`, [e.owner_id]);
      await db.q(`UPDATE agent_apps SET status = 'PAUSED' WHERE entity_id = $1 AND status = 'ACTIVE'`, [e.id]);
    }
    await notify(db, e.owner_id, {
      kind: 'VERIFICATION', ref: `entity:${e.id}`,
      title: next === 'VERIFIED' ? `${e.name} is verified` : `${e.name}: ${next.toLowerCase()}`,
      body: next === 'VERIFIED' ? 'Your organisation panel and Agent Connect are now available. Sign out and back in to refresh access.' : b.note,
    });
    await audit(db, { actorType: 'ADMIN', actorId: req.user.id, action: `ENTITY_${b.decision}`, target: e.id, meta: { note: b.note }, requestId: req.id });
    return row;
  });
  send(res, out);
}));

// ── cases ────────────────────────────────────────────────────────────
adminRouter.get('/cases', wrap(async (req, res) => {
  const f = z.object({ status: z.string().optional(), category: z.enum(INDUSTRIES).optional(), cursor: z.string().optional() }).parse(req.query);
  const c = decodeCursor(f.cursor);
  const rows = await many(`SELECT ${CASE_FIELDS}, c.updated_at::text AS cur,
      (SELECT count(*) FROM recommendations r WHERE r.case_id = c.id AND r.status = 'PENDING')::int AS pending
    FROM cases c LEFT JOIN entities e ON e.id = c.entity_id
    WHERE ($1::text IS NULL OR c.status = $1) AND ($2::text IS NULL OR c.category = $2)
      AND ($3::text IS NULL OR (c.updated_at, c.id) < ($3::timestamptz, $4::uuid))
    ORDER BY c.updated_at DESC, c.id DESC LIMIT 51`, [f.status ?? null, f.category ?? null, c?.t ?? null, c?.id ?? null]);
  const page = rows.slice(0, 50);
  send(res, { items: page.map((r) => ({ ...shapeCase(r), pendingRecommendations: r.pending })), nextCursor: rows.length > 50 ? encodeCursor({ t: page.at(-1).cur, id: page.at(-1).id }) : null });
}));

adminRouter.get('/cases/:id', wrap(async (req, res) => {
  const c = await one(`SELECT ${CASE_FIELDS} FROM cases c LEFT JOIN entities e ON e.id = c.entity_id WHERE c.id = $1`, [req.params.id]);
  if (!c) throw notFound();
  const [timeline, reports, recs, candidates] = await Promise.all([
    many('SELECT * FROM case_events WHERE case_id = $1 ORDER BY id', [c.id]),
    many(`SELECT s.*, p.content, u.handle AS reporter_handle FROM signals s LEFT JOIN posts p ON p.id = s.post_id
      LEFT JOIN users u ON u.id = s.reporter_id WHERE s.case_id = $1 ORDER BY s.created_at`, [c.id]),
    many(`SELECT r.*, a.name AS app_name FROM recommendations r LEFT JOIN agent_apps a ON a.id = r.app_id WHERE r.case_id = $1 ORDER BY r.created_at DESC`, [c.id]),
    many(`SELECT id, name, industry, service_area FROM entities WHERE status = 'VERIFIED' ORDER BY (industry = $1) DESC, name LIMIT 20`, [c.category]),
  ]);
  send(res, {
    case: shapeCase(c),
    timeline: timeline.map((e) => ({ id: e.id, kind: e.kind, actor: { type: e.actor_type, label: e.actor_label }, message: e.message, data: e.data, public: e.public, at: e.created_at })),
    reports: reports.map((r) => ({ id: r.id, title: r.title, summary: r.summary, severity: r.severity, place: r.place, lat: r.lat, lng: r.lng, reporter: r.reporter_handle ?? 'mesh device', excerpt: r.content, at: r.created_at })),
    recommendations: recs.map(shapeRec),
    routeCandidates: candidates,
  });
}));

adminRouter.post('/cases/:id/route', wrap(async (req, res) => {
  const b = z.object({ entityId: z.string().uuid(), note: z.string().max(300).optional() }).parse(req.body);
  const c = await tx((db) => routeCase(db, req.params.id, b.entityId, actor(req), b));
  send(res, { id: c.id, status: c.status, entityId: c.entity_id, version: c.version });
}));

adminRouter.post('/cases/:id/status', wrap(async (req, res) => {
  const b = z.object({ to: z.string(), message: z.string().max(500).optional(), expectedVersion: z.number().int().optional() }).parse(req.body);
  const c = await tx((db) => transition(db, req.params.id, b.to, actor(req), b));
  send(res, { id: c.id, status: c.status, version: c.version });
}));

adminRouter.post('/cases/:id/updates', wrap(async (req, res) => {
  const b = z.object({ kind: z.enum(['RESPONSE', 'ACTION']), text: z.string().trim().min(2).max(2000) }).parse(req.body);
  const ev = await tx((db) => postEntityUpdate(db, req.params.id, b.kind, b.text, actor(req)));
  send(res, { eventId: ev.id }, 201);
}));

adminRouter.get('/recommendations', wrap(async (req, res) => {
  const { status = 'PENDING' } = z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional() }).parse(req.query);
  const rows = await many(`SELECT r.*, c.case_no, c.title AS case_title, a.name AS app_name, left(p.content, 200) AS post_excerpt
    FROM recommendations r LEFT JOIN cases c ON c.id = r.case_id LEFT JOIN agent_apps a ON a.id = r.app_id LEFT JOIN posts p ON p.id = r.post_id
    WHERE r.status = $1 ORDER BY r.created_at DESC LIMIT 100`, [status]);
  send(res, { items: rows.map(shapeRec) });
}));

adminRouter.post('/recommendations/:id/decide', wrap(async (req, res) => {
  const b = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().max(300).optional(), editedText: z.string().max(2000).optional() }).parse(req.body);
  const r = await tx((db) => decide(db, req.params.id, { userId: req.user.id, role: 'ADMIN', requestId: req.id }, b));
  send(res, shapeRec(r));
}));

// ── moderation ───────────────────────────────────────────────────────
adminRouter.get('/posts', wrap(async (req, res) => {
  const { topic } = z.object({ topic: z.string().optional() }).parse(req.query);
  const rows = await many(`${POST_SELECT} WHERE p.deleted_at IS NULL AND ($2::text IS NULL OR p.topic = $2) ORDER BY p.created_at DESC LIMIT 100`, [null, topic ?? null]);
  send(res, { items: rows.map(shapePost) });
}));

adminRouter.delete('/posts/:id', wrap(async (req, res) => {
  const { reason } = z.object({ reason: z.string().min(3).max(200) }).parse(req.body ?? {});
  const r = await q('UPDATE posts SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL', [req.params.id]);
  if (!r.rowCount) throw notFound();
  await audit(null, { actorType: 'ADMIN', actorId: req.user.id, action: 'POST_REMOVED', target: req.params.id, meta: { reason }, requestId: req.id });
  send(res, { ok: true });
}));

// ── AI apps at every level ──────────────────────────────────────────
//   Supreme (system-wide) and Industry apps are created here; organisation agents by each organisation.
adminRouter.get('/supreme-apps', wrap(async (_req, res) => {
  const rows = await many(`SELECT * FROM agent_apps WHERE kind IN ('SUPREME','INDUSTRY') ORDER BY created_at DESC`);
  const agents = await many(`SELECT a.*, e.name AS entity_name, e.industry AS entity_industry FROM agent_apps a JOIN entities e ON e.id = a.entity_id WHERE a.kind = 'AGENT' ORDER BY a.created_at DESC`);
  send(res, {
    items: rows.filter((a) => a.kind === 'SUPREME').map(shapeApp),
    industryApps: rows.filter((a) => a.kind === 'INDUSTRY').map(shapeApp),
    agents: agents.map((a) => ({ ...shapeApp(a), entityName: a.entity_name, industry: a.entity_industry })),
    availableScopes: SUPREME_SCOPES, industryScopes: INDUSTRY_SCOPES, industries: INDUSTRIES, levels: LEVELS,
  });
}));

adminRouter.post('/supreme-apps', wrap(async (req, res) => {
  const b = z.object({ name: z.string().trim().min(2).max(60), scopes: z.array(z.enum(SUPREME_SCOPES)).min(1).default(SUPREME_SCOPES) }).parse(req.body);
  const out = await tx((db) => createApp(db, { kind: 'SUPREME', ownerId: req.user.id, name: b.name, scopes: b.scopes, requestId: req.id }));
  send(res, out, 201);
}));

adminRouter.post('/industry-apps', wrap(async (req, res) => {
  const b = z.object({
    name: z.string().trim().min(2).max(60), industry: z.enum(INDUSTRIES),
    scopes: z.array(z.enum(INDUSTRY_SCOPES)).min(1).default(INDUSTRY_SCOPES),
  }).parse(req.body);
  const out = await tx((db) => createApp(db, { kind: 'INDUSTRY', industry: b.industry, ownerId: req.user.id, name: b.name, scopes: b.scopes, requestId: req.id }));
  send(res, out, 201);
}));

const rotateApp = wrap(async (req, res) => {
  send(res, await tx((db) => rotateSecret(db, req.params.id, { userId: req.user.id, requestId: req.id })));
});
const patchApp = wrap(async (req, res) => {
  const b = z.object({
    webhookUrl: z.string().url().max(300).nullish(), webhookEvents: z.array(z.string()).max(20).optional(),
    queryUrl: z.string().url().max(300).nullish(), status: z.enum(['ACTIVE', 'PAUSED', 'REVOKED']).optional(),
  }).parse(req.body);
  const app = await one(`SELECT kind FROM agent_apps WHERE id = $1`, [req.params.id]);
  if (app?.kind === 'INDUSTRY') delete b.queryUrl;   // "Ask" is answered by Supreme only
  send(res, await tx((db) => updateWebhook(db, req.params.id, b, { userId: req.user.id, requestId: req.id })));
});
adminRouter.post('/supreme-apps/:id/rotate', rotateApp);
adminRouter.patch('/supreme-apps/:id', patchApp);
adminRouter.post('/industry-apps/:id/rotate', rotateApp);
adminRouter.patch('/industry-apps/:id', patchApp);

// How far each Supreme app has swept through the system.
adminRouter.get('/supreme-apps/:id/sweep', wrap(async (req, res) => {
  const app = await one(`SELECT id FROM agent_apps WHERE id = $1 AND kind = 'SUPREME'`, [req.params.id]);
  if (!app) throw notFound('Supreme app not found');
  send(res, await manifest(app.id));
}));

// The same algorithms the Industry and Supreme levels read.
adminRouter.get('/intelligence', rateLimit({ name: 'intel', limit: 30, windowSec: 60 }), wrap(async (req, res) => {
  const f = z.object({ industry: z.enum([...INDUSTRIES, 'ALL']).default('ALL'), window: z.enum(['24h', '7d', '30d']).default('7d') }).parse(req.query);
  send(res, f.industry === 'ALL' ? await systemIntelligence({ window: f.window }) : await industryIntelligence(f.industry, { window: f.window }));
}));

adminRouter.get('/webhooks', wrap(async (_req, res) => {
  const rows = await many(`SELECT d.id, d.event, d.status, d.attempts, d.last_error, d.created_at, a.name AS app_name, a.kind
    FROM webhook_deliveries d JOIN agent_apps a ON a.id = d.app_id ORDER BY d.id DESC LIMIT 100`);
  send(res, { items: rows });
}));

adminRouter.post('/webhooks/:id/retry', wrap(async (req, res) => {
  const r = await q(`UPDATE webhook_deliveries SET status = 'PENDING', attempts = 0, next_attempt_at = now() WHERE id = $1 AND status = 'DEAD'`, [req.params.id]);
  if (!r.rowCount) throw notFound('No failed delivery with that id');
  await audit(null, { actorType: 'ADMIN', actorId: req.user.id, action: 'WEBHOOK_RETRY', target: req.params.id, requestId: req.id });
  send(res, { ok: true });
}));

adminRouter.get('/audit', wrap(async (req, res) => {
  const { before } = z.object({ before: z.coerce.number().int().optional() }).parse(req.query);
  const rows = await many(`SELECT a.*, u.handle FROM audit_log a LEFT JOIN users u ON u.id::text = a.actor_id
    WHERE ($1::bigint IS NULL OR a.id < $1) ORDER BY a.id DESC LIMIT 100`, [before ?? null]);
  send(res, { items: rows, nextBefore: rows.length === 100 ? rows.at(-1).id : null });
}));

adminRouter.get('/health', wrap(async (_req, res) => send(res, await health())));

// ── Supreme accountability: every account's progress, reports, briefs and the response audit ──
adminRouter.get('/accountability', wrap(async (req, res) => {
  const { days = 30 } = z.object({ days: z.coerce.number().int().min(1).max(90).optional() }).parse(req.query);
  send(res, await acct.accountabilityBoard(days));
}));

adminRouter.get('/accountability/:entityId', wrap(async (req, res) => {
  const e = await one(`SELECT id, name, handle, kind, industry, service_area, ai_autopublish FROM entities WHERE id = $1`, [req.params.entityId]);
  if (!e) throw notFound('Account not found');
  const [reports, briefs, audits, surveys, mentions] = await Promise.all([
    acct.listReports({ entityId: e.id, limit: 10 }), acct.listBriefs(e.id, 10), acct.listAudits({ entityId: e.id, includeCleared: true, limit: 100 }),
    acct.entitySurveys(e.id), acct.mentionsFor(e.id, { status: 'all', limit: 30 }),
  ]);
  send(res, { account: e, reports, briefs, audits, surveys, mentions });
}));

adminRouter.get('/reports', wrap(async (_req, res) => send(res, { items: await acct.listReports({ limit: 100 }) })));
adminRouter.get('/audits', wrap(async (req, res) => {
  const { cleared } = z.object({ cleared: z.enum(['true', 'false']).optional() }).parse(req.query);
  send(res, { items: await acct.listAudits({ includeCleared: cleared === 'true' }) });
}));

adminRouter.post('/audits/run', wrap(async (req, res) => {
  const out = await acct.runAudit();
  await audit(null, { actorType: 'ADMIN', actorId: req.user.id, action: 'RESPONSE_AUDIT_RUN', meta: out, requestId: req.id });
  send(res, out);
}));

adminRouter.post('/briefs/send', wrap(async (req, res) => {
  const b = z.object({ entityId: z.string().uuid().optional(), days: z.number().int().min(1).max(90).default(7) }).parse(req.body ?? {});
  const out = b.entityId
    ? { sent: 1, id: (await tx((db) => acct.sendBrief(db, b.entityId, { days: b.days }))).id }
    : await acct.sendAllBriefs({ days: b.days });
  await audit(null, { actorType: 'ADMIN', actorId: req.user.id, action: 'BRIEFS_SENT', meta: out, requestId: req.id });
  send(res, out);
}));

// ── data collection and matching ─────────────────────────────────────
const dataFilters = z.object({
  days: z.coerce.number().int().min(1).max(90).default(7),
  industry: z.enum(INDUSTRIES).optional(),
  place: z.string().trim().max(80).optional(),
  format: z.enum(['json', 'csv']).default('json'),
  table: z.string().max(20).default('daily'),
});
adminRouter.get('/data', rateLimit({ name: 'data', limit: 60, windowSec: 60 }), wrap(async (req, res) => {
  const f = dataFilters.parse(req.query);
  const data = await explore(f);
  if (f.format === 'csv') {
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="nexa-${f.table}-${f.days}d.csv"`);
    return res.send(toCsv(data, f.table));
  }
  send(res, data);
}));

adminRouter.get('/matching', wrap(async (req, res) => {
  const f = z.object({ industry: z.enum(INDUSTRIES).optional(), status: z.enum(['all', 'matched', 'unmatched']).default('all') }).parse(req.query);
  send(res, await matching(f));
}));
