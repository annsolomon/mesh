// Verified organisation panel API. Everything is scoped to req.entity (the caller's own org).
import { Router } from 'express';
import { z } from 'zod';
import { many, one, q, tx } from '../db/pool.js';
import { send, wrap } from '../lib/http.js';
import { forbidden, notFound } from '../lib/errors.js';
import { requireUser, requireVerifiedEntity } from '../auth/middleware.js';
import { CASE_FIELDS, postEntityUpdate, shapeCase, transition } from '../services/cases.js';
import { decide, shapeRec } from '../services/recommendations.js';
import { pulse, responsiveness } from '../intelligence/pulse.js';
import { createApp, rotateSecret, shapeApp, AGENT_SCOPES, updateWebhook } from '../services/agentApps.js';
import { audit } from '../lib/audit.js';
import * as acct from '../services/accountability.js';
import { explore, toCsv } from '../intelligence/data.js';

export const verifiedRouter = Router();
verifiedRouter.use(requireUser, requireVerifiedEntity);

const actor = (req) => ({ type: 'ENTITY', role: 'VERIFIED', userId: req.user.id, entityId: req.entity.id, label: req.entity.name, requestId: req.id });

verifiedRouter.get('/overview', wrap(async (req, res) => {
  const [p, r, counts, pending, apps] = await Promise.all([
    pulse({ window: '7d', scope: { industry: req.entity.industry } }),
    responsiveness({ scope: { entityId: req.entity.id } }),
    one(`SELECT count(*) FILTER (WHERE status = 'ROUTED')::int AS awaiting_ack,
      count(*) FILTER (WHERE status IN ('ACKNOWLEDGED','IN_PROGRESS','BLOCKED','ACTION_TAKEN','MONITORING','PARTIALLY_RESOLVED'))::int AS active,
      count(*) FILTER (WHERE status = 'REOPENED')::int AS reopened,
      count(*) FILTER (WHERE status IN ('RESOLVED','CLOSED'))::int AS resolved
      FROM cases WHERE entity_id = $1`, [req.entity.id]),
    one(`SELECT count(*)::int AS n FROM recommendations r JOIN cases c ON c.id = r.case_id WHERE c.entity_id = $1 AND r.status = 'PENDING' AND r.kind IN ('RESPONSE','ACTION','STATUS_CHANGE','NOTE')`, [req.entity.id]),
    many(`SELECT id, name, status, last_seen_at FROM agent_apps WHERE entity_id = $1 AND status <> 'REVOKED'`, [req.entity.id]),
  ]);
  const entity = await one('SELECT id, name, handle, industry, kind, description, service_area, website, verified_at, is_demo, ai_autopublish FROM entities WHERE id = $1', [req.entity.id]);
  const extra = await one(`SELECT
      (SELECT count(*) FROM post_mentions WHERE entity_id = $1 AND answered_at IS NULL)::int AS open_tags,
      (SELECT count(*) FROM surveys WHERE entity_id = $1 AND status = 'OPEN')::int AS open_surveys,
      (SELECT count(*) FROM supreme_briefs WHERE entity_id = $1 AND read_at IS NULL)::int AS unread_briefs,
      (SELECT count(*) FROM response_audits WHERE entity_id = $1 AND cleared_at IS NULL AND severity <> 'INFO')::int AS audit_open,
      (SELECT count(*) FROM recommendations WHERE entity_id = $1 AND case_id IS NULL AND status = 'PENDING')::int AS pending_other`, [req.entity.id]);
  const lastReport = (await acct.listReports({ entityId: req.entity.id, limit: 1 }))[0] ?? null;
  send(res, { entity, counts, pendingRecommendations: pending.n + extra.pending_other, agents: apps, pulse: p, responsiveness: r, accountability: { ...extra, lastReport } });
}));

verifiedRouter.get('/cases', wrap(async (req, res) => {
  const { view = 'mine', status } = z.object({ view: z.enum(['mine', 'industry']).optional(), status: z.string().optional() }).parse(req.query);
  // "industry" = unrouted cases in my field, read-only, so orgs can see what's emerging
  const rows = view === 'mine'
    ? await many(`SELECT ${CASE_FIELDS} FROM cases c LEFT JOIN entities e ON e.id = c.entity_id WHERE c.entity_id = $1 AND ($2::text IS NULL OR c.status = $2) ORDER BY c.updated_at DESC LIMIT 100`, [req.entity.id, status ?? null])
    : await many(`SELECT ${CASE_FIELDS} FROM cases c LEFT JOIN entities e ON e.id = c.entity_id WHERE c.entity_id IS NULL AND c.category = $1 AND c.status NOT IN ('CLOSED') ORDER BY c.independent_reports DESC, c.updated_at DESC LIMIT 50`, [req.entity.industry]);
  send(res, { items: rows.map(shapeCase) });
}));

async function ownCase(req) {
  const c = await one(`SELECT ${CASE_FIELDS} FROM cases c LEFT JOIN entities e ON e.id = c.entity_id WHERE c.id = $1`, [req.params.id]);
  if (!c) throw notFound('Case not found');
  if (c.entity_id !== req.entity.id && !(c.entity_id === null && c.category === req.entity.industry)) throw forbidden('This case is not routed to your organisation');
  return c;
}

verifiedRouter.get('/cases/:id', wrap(async (req, res) => {
  const c = await ownCase(req);
  const [timeline, reports, recs] = await Promise.all([
    many('SELECT id, kind, actor_type, actor_label, message, data, public, created_at FROM case_events WHERE case_id = $1 ORDER BY id', [c.id]),
    many(`SELECT s.id, s.title, s.summary, s.severity, s.place, s.lat, s.lng, s.created_at, p.content
      FROM signals s LEFT JOIN posts p ON p.id = s.post_id AND p.visibility = 'PUBLIC' WHERE s.case_id = $1 ORDER BY s.created_at`, [c.id]),
    many(`SELECT r.*, a.name AS app_name FROM recommendations r LEFT JOIN agent_apps a ON a.id = r.app_id WHERE r.case_id = $1 ORDER BY r.created_at DESC`, [c.id]),
  ]);
  send(res, {
    case: shapeCase(c), readOnly: c.entity_id !== req.entity.id,
    timeline: timeline.map((e) => ({ id: e.id, kind: e.kind, actor: { type: e.actor_type, label: e.actor_label }, message: e.message, data: e.data, public: e.public, at: e.created_at })),
    reports: reports.map((r) => ({ id: r.id, title: r.title, summary: r.summary, severity: r.severity, place: r.place, lat: r.lat, lng: r.lng, excerpt: r.content, at: r.created_at })),
    recommendations: recs.map(shapeRec),
  });
}));

verifiedRouter.post('/cases/:id/status', wrap(async (req, res) => {
  const b = z.object({ to: z.string(), message: z.string().max(500).optional(), expectedVersion: z.number().int().optional() }).parse(req.body);
  const c = await tx((db) => transition(db, req.params.id, b.to, actor(req), b));
  send(res, { id: c.id, status: c.status, version: c.version });
}));

verifiedRouter.post('/cases/:id/updates', wrap(async (req, res) => {
  const b = z.object({ kind: z.enum(['RESPONSE', 'ACTION', 'NOTE']), text: z.string().trim().min(2).max(2000) }).parse(req.body);
  const ev = await tx(async (db) => {
    if (b.kind === 'NOTE') {
      const c = await db.one('SELECT entity_id FROM cases WHERE id = $1', [req.params.id]);
      if (c?.entity_id !== req.entity.id) throw forbidden();
      return db.one(`INSERT INTO case_events (case_id, kind, actor_type, actor_id, actor_label, message, public)
        VALUES ($1,'NOTE','ENTITY',$2,$3,$4,false) RETURNING id`, [req.params.id, req.user.id, req.entity.name, b.text]);
    }
    return postEntityUpdate(db, req.params.id, b.kind, b.text, actor(req));
  });
  send(res, { eventId: ev.id }, 201);
}));

verifiedRouter.get('/recommendations', wrap(async (req, res) => {
  const { status = 'PENDING' } = z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional() }).parse(req.query);
  const rows = await many(`SELECT r.*, c.case_no, c.title AS case_title, a.name AS app_name, left(p.content, 200) AS post_excerpt
    FROM recommendations r LEFT JOIN cases c ON c.id = r.case_id LEFT JOIN agent_apps a ON a.id = r.app_id LEFT JOIN posts p ON p.id = r.post_id
    WHERE COALESCE(c.entity_id, r.entity_id) = $1 AND r.status = $2 AND r.kind IN ('RESPONSE','ACTION','STATUS_CHANGE','NOTE','REPLY','SURVEY')
    ORDER BY r.created_at DESC LIMIT 100`, [req.entity.id, status]);
  send(res, { items: rows.map(shapeRec) });
}));

verifiedRouter.post('/recommendations/:id/decide', wrap(async (req, res) => {
  const b = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().max(300).optional(), editedText: z.string().max(2000).optional() }).parse(req.body);
  const r = await tx((db) => decide(db, req.params.id, { userId: req.user.id, role: 'VERIFIED', entityId: req.entity.id, entityName: req.entity.name, requestId: req.id }, b));
  send(res, shapeRec(r));
}));

// ── the org's own agentic AI (Agent Connect) ─────────────────────────
verifiedRouter.get('/agent-apps', wrap(async (req, res) => {
  const rows = await many(`SELECT * FROM agent_apps WHERE entity_id = $1 AND kind = 'AGENT' ORDER BY created_at DESC`, [req.entity.id]);
  const deliveries = await many(`SELECT d.id, d.event, d.status, d.attempts, d.last_error, d.created_at, d.app_id FROM webhook_deliveries d
    JOIN agent_apps a ON a.id = d.app_id WHERE a.entity_id = $1 ORDER BY d.id DESC LIMIT 30`, [req.entity.id]);
  send(res, { items: rows.map(shapeApp), deliveries, availableScopes: AGENT_SCOPES });
}));

verifiedRouter.post('/agent-apps', wrap(async (req, res) => {
  const b = z.object({ name: z.string().trim().min(2).max(60), scopes: z.array(z.enum(AGENT_SCOPES)).min(1).default(AGENT_SCOPES) }).parse(req.body);
  const out = await tx((db) => createApp(db, { kind: 'AGENT', entityId: req.entity.id, ownerId: req.user.id, name: b.name, scopes: b.scopes, requestId: req.id }));
  send(res, out, 201);
}));

verifiedRouter.post('/agent-apps/:id/rotate', wrap(async (req, res) => {
  const out = await tx((db) => rotateSecret(db, req.params.id, { entityId: req.entity.id, userId: req.user.id, requestId: req.id }));
  send(res, out);
}));

verifiedRouter.patch('/agent-apps/:id', wrap(async (req, res) => {
  const b = z.object({
    webhookUrl: z.string().url().max(300).nullish(), webhookEvents: z.array(z.string()).max(20).optional(),
    status: z.enum(['ACTIVE', 'PAUSED', 'REVOKED']).optional(),
  }).parse(req.body);
  const out = await tx((db) => updateWebhook(db, req.params.id, b, { entityId: req.entity.id, userId: req.user.id, requestId: req.id }));
  send(res, out);
}));

verifiedRouter.post('/deliveries/:id/retry', wrap(async (req, res) => {
  const r = await q(`UPDATE webhook_deliveries d SET status = 'PENDING', next_attempt_at = now(), attempts = 0
    FROM agent_apps a WHERE d.id = $1 AND a.id = d.app_id AND a.entity_id = $2 AND d.status = 'DEAD'`, [req.params.id, req.entity.id]);
  if (!r.rowCount) throw notFound('No failed delivery with that id');
  await audit(null, { actorType: 'ENTITY', actorId: req.user.id, action: 'WEBHOOK_RETRY', target: req.params.id, requestId: req.id });
  send(res, { ok: true });
}));

// ── tags, replies, related posts ─────────────────────────────────────
verifiedRouter.get('/mentions', wrap(async (req, res) => {
  const { status = 'open' } = z.object({ status: z.enum(['all', 'open', 'answered']).optional() }).parse(req.query);
  send(res, { items: await acct.mentionsFor(req.entity.id, { status }) });
}));

verifiedRouter.post('/posts/:id/reply', wrap(async (req, res) => {
  const b = z.object({ text: z.string().trim().min(2).max(1000) }).parse(req.body);
  const out = await tx((db) => acct.replyAsAccount(db, { entityId: req.entity.id, postId: req.params.id, text: b.text, userId: req.user.id, requestId: req.id }));
  send(res, out, 201);
}));

verifiedRouter.get('/feed', wrap(async (req, res) => {
  send(res, { items: (await acct.relatedFeed(req.entity.id, { limit: 100 })).reverse() });
}));

// ── surveys ──────────────────────────────────────────────────────────
verifiedRouter.get('/surveys', wrap(async (req, res) => send(res, { items: await acct.entitySurveys(req.entity.id) })));

verifiedRouter.post('/surveys', wrap(async (req, res) => {
  const s = await tx((db) => acct.createSurvey(db, req.entity.id, req.body, { source: 'ENTITY', userId: req.user.id }));
  await audit(null, { actorType: 'ENTITY', actorId: req.user.id, action: 'SURVEY_STARTED', target: s.id, requestId: req.id });
  send(res, acct.shapeSurvey(s), 201);
}));

verifiedRouter.get('/surveys/:id', wrap(async (req, res) => {
  const r = await acct.surveyResults(req.params.id);
  if (r.survey.entity.id !== req.entity.id) throw forbidden('Not your survey');
  send(res, r);
}));

verifiedRouter.post('/surveys/:id/close', wrap(async (req, res) => {
  send(res, await tx((db) => acct.closeSurvey(db, req.params.id, req.entity.id)));
}));

// ── progress reports to Supreme, briefs from Supreme, audit ──────────
verifiedRouter.get('/reports', wrap(async (req, res) => send(res, { items: await acct.listReports({ entityId: req.entity.id }) })));

verifiedRouter.get('/reports/preview', wrap(async (req, res) => {
  const { days = 7 } = z.object({ days: z.coerce.number().int().min(1).max(90).optional() }).parse(req.query);
  const to = new Date();
  const m = await acct.computeMetrics(req.entity.id, new Date(to.getTime() - days * 86400e3), to);
  send(res, { days, metrics: m, review: acct.reviewMetrics(m) });
}));

verifiedRouter.post('/reports', wrap(async (req, res) => {
  const b = z.object({ days: z.number().int().min(1).max(90).default(7), narrative: z.string().max(4000).default('') }).parse(req.body ?? {});
  const r = await tx((db) => acct.submitReport(db, { entityId: req.entity.id, days: b.days, narrative: b.narrative, source: 'ENTITY', userId: req.user.id }));
  await audit(null, { actorType: 'ENTITY', actorId: req.user.id, action: 'REPORT_SUBMITTED', target: r.id, requestId: req.id });
  send(res, { id: r.id, metrics: r.metrics, review: r.review }, 201);
}));

verifiedRouter.get('/briefs', wrap(async (req, res) => send(res, { items: await acct.listBriefs(req.entity.id, 30) })));

verifiedRouter.post('/briefs/:id/read', wrap(async (req, res) => {
  await q(`UPDATE supreme_briefs SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND entity_id = $2`, [req.params.id, req.entity.id]);
  send(res, { ok: true });
}));

verifiedRouter.get('/audits', wrap(async (req, res) => {
  const { cleared } = z.object({ cleared: z.enum(['true', 'false']).optional() }).parse(req.query);
  send(res, { items: await acct.listAudits({ entityId: req.entity.id, includeCleared: cleared === 'true' }) });
}));

verifiedRouter.patch('/settings', wrap(async (req, res) => {
  const b = z.object({ aiAutopublish: z.boolean() }).parse(req.body);
  await acct.setAutopublish(req.entity.id, b.aiAutopublish);
  await audit(null, { actorType: 'ENTITY', actorId: req.user.id, action: 'AI_AUTOPUBLISH_SET', target: req.entity.id, meta: b, requestId: req.id });
  send(res, { aiAutopublish: b.aiAutopublish });
}));

// ── the account's own data collection: its field, its area, its tags ──
verifiedRouter.get('/data', wrap(async (req, res) => {
  const f = z.object({ days: z.coerce.number().int().min(1).max(90).default(7), format: z.enum(['json', 'csv']).default('json'),
    table: z.string().max(20).default('daily'), place: z.string().trim().max(80).optional() }).parse(req.query);
  const data = await explore({ days: f.days, place: f.place, entityId: req.entity.id });
  if (f.format === 'csv') {
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="nexa-${f.table}-${f.days}d.csv"`);
    return res.send(toCsv(data, f.table));
  }
  send(res, data);
}));
