// NEXA Agent Connect — a Graph-API-style surface for external agentic AI, at three levels:
//   SUPREME (whole system, sweeps every bit) · INDUSTRY (one industry + general algorithms) · AGENT (one organisation).
// Pattern borrowed from Instagram/Meta Graph: app credentials → short-lived token →
// scoped resource endpoints → signed webhooks. Agents never act directly: every
// consequential step is a recommendation that a human approves.
import { Router } from 'express';
import express from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { many, one, q, tx } from '../db/pool.js';
import { send, wrap } from '../lib/http.js';
import { forbidden, notFound, unauthorized, unprocessable } from '../lib/errors.js';
import { requireAgent, requireScope } from '../auth/middleware.js';
import { rateLimit } from '../lib/ratelimit.js';
import { config } from '../config.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { CASE_FIELDS, addEvent, shapeCase } from '../services/cases.js';
import { propose, shapeRec } from '../services/recommendations.js';
import * as acct from '../services/accountability.js';
import { pulse, responsiveness } from '../intelligence/pulse.js';
import { describeLevel, INDUSTRIES, LEVELS, viewFor } from '../services/levels.js';
import { industryIntelligence, systemIntelligence } from '../intelligence/industry.js';
import { manifest, readPage, RESOURCES } from '../intelligence/sweep.js';
import { shapeApp, updateWebhook } from '../services/agentApps.js';
import { audit } from '../lib/audit.js';
import { WEBHOOK_EVENTS, bus } from '../realtime/bus.js';

export const oauthRouter = Router();
oauthRouter.use(express.urlencoded({ extended: false }));

oauthRouter.post('/token', rateLimit({ name: 'oauth', limit: 30, windowSec: 60, key: (r) => r.ip }), wrap(async (req, res) => {
  const b = z.object({
    grant_type: z.literal('client_credentials'), client_id: z.string().min(8), client_secret: z.string().min(8), scope: z.string().optional(),
  }).parse(req.body);
  const app = await one(`SELECT a.*, e.status AS entity_status FROM agent_apps a LEFT JOIN entities e ON e.id = a.entity_id WHERE client_id = $1`, [b.client_id]);
  if (!app || app.status !== 'ACTIVE' || !(await bcrypt.compare(b.client_secret, app.client_secret_hash))) throw unauthorized('Invalid client credentials');
  if (app.kind === 'AGENT' && app.entity_status !== 'VERIFIED') throw forbidden('Organisation is not verified');
  const requested = b.scope ? b.scope.split(/[\s,]+/).filter(Boolean) : app.scopes;
  const scopes = requested.filter((s) => app.scopes.includes(s));
  const token = randomToken('nxa_', 32);
  await q(`INSERT INTO agent_tokens (token_hash, app_id, scopes, expires_at) VALUES ($1,$2,$3, now() + make_interval(secs => $4))`,
    [sha256(token), app.id, scopes, config.agentTokenTtlSec]);
  await q('DELETE FROM agent_tokens WHERE expires_at < now()');
  res.set('cache-control', 'no-store');
  res.json({ access_token: token, token_type: 'bearer', expires_in: config.agentTokenTtlSec, scope: scopes.join(' ') });
}));

export const graphRouter = Router();
graphRouter.use(requireAgent, rateLimit({ name: 'graph', limit: 600, windowSec: 60 }));

const isSupreme = (req) => req.agent.kind === 'SUPREME';
const only = (...kinds) => (req, _res, next) => (kinds.includes(req.agent.kind)
  ? next()
  : next(forbidden(`${kinds.map((k) => LEVELS[k].label).join(' or ')} apps only`)));

async function visibleCase(req, id) {
  const v = viewFor(req.agent);
  const c = await one(`SELECT ${CASE_FIELDS} FROM cases c LEFT JOIN entities e ON e.id = c.entity_id WHERE c.id = $1`, [id]);
  if (!c) throw notFound('Case not found');
  if (v.caseEntityId && c.entity_id !== v.caseEntityId) throw forbidden('This case is not routed to your organisation');
  if (v.caseCategory && c.category !== v.caseCategory) throw forbidden('This case is outside your industry');
  return c;
}

graphRouter.get('/me', wrap(async (req, res) => {
  const app = await one('SELECT * FROM agent_apps WHERE id = $1', [req.agent.appId]);
  const entity = req.agent.entityId ? await one('SELECT id, name, industry, service_area FROM entities WHERE id = $1', [req.agent.entityId]) : null;
  send(res, { app: shapeApp(app), entity, level: describeLevel(req.agent, entity), grantedScopes: req.agent.scopes, webhookEvents: WEBHOOK_EVENTS });
}));

graphRouter.put('/me/webhook', requireScope('webhooks:manage'), wrap(async (req, res) => {
  const b = z.object({
    url: z.string().url().max(300).nullable(), events: z.array(z.enum(WEBHOOK_EVENTS)).default(['case.routed', 'case.updated']),
    queryUrl: z.string().url().max(300).nullish(),
  }).parse(req.body);
  const patch = { webhookUrl: b.url, webhookEvents: b.events, ...(isSupreme(req) && b.queryUrl !== undefined ? { queryUrl: b.queryUrl } : {}) };
  const out = await tx((db) => updateWebhook(db, req.agent.appId, patch, { entityId: req.agent.entityId ?? undefined, userId: null, requestId: req.id }));
  send(res, out);
}));

graphRouter.get('/cases', requireScope('cases:read'), wrap(async (req, res) => {
  const v = viewFor(req.agent);
  const f = z.object({
    status: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50),
    unrouted: z.enum(['true', 'false']).optional(), category: z.enum(INDUSTRIES).optional(),
  }).parse(req.query);
  if (f.category && v.caseCategory && f.category !== v.caseCategory) throw forbidden('This app is limited to its own industry');
  const rows = await many(`SELECT ${CASE_FIELDS} FROM cases c LEFT JOIN entities e ON e.id = c.entity_id
    WHERE ($1::uuid IS NULL OR c.entity_id = $1) AND ($2::text IS NULL OR c.status = $2)
      AND ($3::text IS NULL OR c.category = $3) AND ($5::boolean IS NULL OR (c.entity_id IS NULL) = $5)
    ORDER BY c.updated_at DESC LIMIT $4`,
  [v.caseEntityId, f.status ?? null, v.caseCategory ?? f.category ?? null, f.limit, f.unrouted ? f.unrouted === 'true' : null]);
  send(res, { data: rows.map(shapeCase) });
}));

graphRouter.get('/cases/:id', requireScope('cases:read'), wrap(async (req, res) => {
  const c = await visibleCase(req, req.params.id);
  const [timeline, reports, feedback, pending] = await Promise.all([
    many(`SELECT kind, actor_type, actor_label, message, data, created_at FROM case_events WHERE case_id = $1 ORDER BY id`, [c.id]),
    // no reporter identities, ever
    many(`SELECT s.id, s.title, s.summary, s.severity, s.place, s.lat, s.lng, s.created_at, p.content
      FROM signals s LEFT JOIN posts p ON p.id = s.post_id AND p.visibility = 'PUBLIC' WHERE s.case_id = $1 AND s.visibility = 'PUBLIC'`, [c.id]),
    one(`SELECT count(*) FILTER (WHERE verdict='YES')::int AS yes, count(*) FILTER (WHERE verdict='PARTIAL')::int AS partial,
      count(*) FILTER (WHERE verdict='NO')::int AS no FROM feedback WHERE case_id = $1`, [c.id]),
    many(`SELECT kind, source, count(*)::int AS n FROM recommendations WHERE case_id = $1 AND status = 'PENDING' GROUP BY 1, 2`, [c.id]),
  ]);
  send(res, { data: { ...shapeCase(c), timeline, reports, feedback, pendingRecommendations: pending } });
}));

graphRouter.post('/cases/:id/analysis', requireScope('analysis:write'), rateLimit({ name: 'analysis', limit: 60, windowSec: 60 }), wrap(async (req, res) => {
  const b = z.object({
    summary: z.string().trim().min(3).max(2000), findings: z.record(z.unknown()).default({}),
    confidence: z.enum(['LOW', 'MEDIUM', 'HIGH']).default('MEDIUM'), model: z.string().max(80).optional(),
  }).parse(req.body);
  const c = await visibleCase(req, req.params.id);
  const ev = await tx(async (db) => {
    const e = await addEvent(db, c.id, {
      kind: 'AI_ANALYSIS', actorType: viewFor(req.agent).actorType, actorId: req.agent.appId, actorLabel: req.agent.name,
      message: b.summary, data: { findings: b.findings, confidence: b.confidence, model: b.model ?? null }, isPublic: false,
    });
    await audit(db, { actorType: 'AGENT', actorId: req.agent.appId, action: 'AI_ANALYSIS', target: c.id, requestId: req.id });
    return e;
  });
  setImmediate(() => bus.emit('event', { event: 'case.analysis', data: { caseId: c.id, app: req.agent.name }, live: { audience: 'admin' }, at: new Date().toISOString() }));
  send(res, { id: ev.id, label: 'AI analysis — not a verified fact' }, 201);
}));

graphRouter.post('/cases/:id/recommendations', requireScope('recommendations:write'), rateLimit({ name: 'recs', limit: 30, windowSec: 60 }), wrap(async (req, res) => {
  const v = viewFor(req.agent);
  const b = z.object({
    kind: z.enum(['RESPONSE', 'ACTION', 'STATUS_CHANGE', 'NOTE', 'ROUTE', 'REOPEN', 'REPLY', 'SURVEY']), summary: z.string().trim().min(3).max(300), reason: z.string().max(1000).default(''),
    payload: z.object({ text: z.string().max(2000).optional(), to: z.string().optional(), entityId: z.string().uuid().optional() }).default({}),
    evidence: z.array(z.record(z.unknown())).max(50).default([]),
    confidence: z.enum(['LOW', 'MEDIUM', 'HIGH']).default('MEDIUM'),
  }).parse(req.body);
  if (!v.recKinds.includes(b.kind)) throw unprocessable(`${LEVELS[v.kind].label} apps can propose: ${v.recKinds.join(', ')}`);
  if (['REPLY', 'SURVEY'].includes(b.kind)) throw unprocessable('Replies go to POST /posts/{id}/replies and surveys to POST /surveys');
  if (b.kind === 'STATUS_CHANGE' && !b.payload.to) throw unprocessable('payload.to is required for STATUS_CHANGE');
  if (b.kind === 'ROUTE' && !b.payload.entityId) throw unprocessable('payload.entityId is required for ROUTE');
  if (['RESPONSE', 'ACTION'].includes(b.kind) && !b.payload.text) throw unprocessable('payload.text is required');
  if (b.kind === 'ROUTE') {
    const target = await one(`SELECT industry, status FROM entities WHERE id = $1`, [b.payload.entityId]);
    if (!target || target.status !== 'VERIFIED') throw unprocessable('Cases can only be routed to verified organisations');
    if (v.isIndustry && target.industry !== req.agent.industry) throw unprocessable('Industry apps can only route to organisations in their industry');
  }
  const c = await visibleCase(req, req.params.id);
  const rec = await tx(async (db) => {
    const r = await propose(db, { target: { caseId: c.id }, appId: req.agent.appId, source: v.actorType, kind: b.kind, summary: b.summary,
      reason: b.reason, payload: b.payload, evidence: b.evidence, confidence: b.confidence });
    await audit(db, { actorType: 'AGENT', actorId: req.agent.appId, action: 'RECOMMENDATION_CREATED', target: r.id, meta: { kind: b.kind, caseId: c.id }, requestId: req.id });
    return r;
  });
  setImmediate(() => bus.emit('event', { event: 'recommendation.created', data: { id: rec.id, caseId: c.id, kind: rec.kind }, live: { audience: c.entity_id ? `entity:${c.entity_id}` : 'admin' }, at: new Date().toISOString() }));
  send(res, { data: shapeRec(rec), note: rec.status === 'APPROVED' ? 'Published automatically (this account has autopublish on).' : 'Pending human approval — nothing has been executed.' }, 201);
}));

graphRouter.get('/recommendations', wrap(async (req, res) => {
  const rows = await many(`SELECT r.*, c.case_no, c.title AS case_title FROM recommendations r JOIN cases c ON c.id = r.case_id
    WHERE r.app_id = $1 ORDER BY r.created_at DESC LIMIT 100`, [req.agent.appId]);
  send(res, { data: rows.map(shapeRec) });
}));

graphRouter.get('/signals', requireScope('signals:read'), wrap(async (req, res) => {
  const v = viewFor(req.agent);
  const { since, category } = z.object({ since: z.string().datetime().optional(), category: z.enum(INDUSTRIES).optional() }).parse(req.query);
  if (category && v.industry && category !== v.industry) throw forbidden('This app is limited to its own industry');
  const rows = await many(`SELECT id, case_id, category, severity, title, summary, place, lat, lng, created_at FROM signals
    WHERE visibility = 'PUBLIC' AND ($1::text IS NULL OR category = $1) AND ($2::timestamptz IS NULL OR created_at > $2)
    ORDER BY created_at DESC LIMIT 200`, [v.industry ?? category ?? null, since ?? null]);
  send(res, { data: rows });
}));

graphRouter.get('/insights/pulse', requireScope('insights:read'), wrap(async (req, res) => {
  const f = z.object({ window: z.enum(['24h', '7d', '30d']).default('7d') }).parse(req.query);
  const v = viewFor(req.agent);
  send(res, { data: await pulse({ ...f, scope: v.industry ? { industry: v.industry } : {} }) });
}));

graphRouter.get('/insights/responsiveness', requireScope('insights:read'), wrap(async (req, res) => {
  const v = viewFor(req.agent);
  const scope = v.isAgent ? { entityId: req.agent.entityId } : v.isIndustry ? { industry: req.agent.industry } : {};
  send(res, { data: await responsiveness({ scope }) });
}));

// ── Industry + Supreme: related public posts and organisations ──────────
graphRouter.get('/posts', only('SUPREME', 'INDUSTRY'), requireScope('posts:read'), wrap(async (req, res) => {
  const v = viewFor(req.agent);
  const f = z.object({ since: z.coerce.number().int().min(0).default(0), topic: z.string().max(40).optional() }).parse(req.query);
  if (f.topic && v.industry && f.topic !== v.industry) throw forbidden('This app is limited to its own industry');
  const rows = await many(`SELECT p.id, p.seq, p.content, p.topic, p.intent, p.severity, p.sentiment, p.signal_suggested,
      p.place, p.lat, p.lng, p.via_mesh, p.created_at, u.handle
    FROM posts p LEFT JOIN users u ON u.id = p.author_id
    WHERE p.visibility = 'PUBLIC' AND p.deleted_at IS NULL AND p.seq > $1 AND ($2::text IS NULL OR p.topic = $2)
    ORDER BY p.seq LIMIT 500`, [f.since, v.industry ?? f.topic ?? null]);
  send(res, { data: rows, nextSince: rows.at(-1)?.seq ?? f.since });
}));

graphRouter.get('/entities', only('SUPREME', 'INDUSTRY'), requireScope('entities:read'), wrap(async (req, res) => {
  const v = viewFor(req.agent);
  send(res, { data: await many(`SELECT id, name, industry, kind, service_area, status FROM entities
    WHERE status = 'VERIFIED' AND ($1::text IS NULL OR industry = $1) ORDER BY name`, [v.industry]) });
}));

// Industry algorithms. Industry apps: their own industry. Supreme: any industry, or ALL.
graphRouter.get('/intelligence', wrap(async (req, res) => {
  const v = viewFor(req.agent);
  if (v.isAgent) {
    // an account's Industry AI sees its own field: trends, places, recurring problems — not other accounts' queues
    if (!req.agent.scopes.includes('insights:read')) throw forbidden('Missing scope insights:read');
    const w = z.object({ window: z.enum(['24h', '7d', '30d']).default('7d') }).parse(req.query).window;
    const x = await industryIntelligence(req.agent.industry, { window: w });
    const { routing, organisations, ...visible } = x.algorithms;
    return send(res, { data: { ...x, algorithms: visible, scope: 'own-field' } });
  }
  if (!req.agent.scopes.includes('intelligence:read')) throw forbidden('Missing scope intelligence:read');
  const f = z.object({ window: z.enum(['24h', '7d', '30d']).default('7d'), industry: z.enum([...INDUSTRIES, 'ALL']).optional() }).parse(req.query);
  if (v.isIndustry && f.industry && f.industry !== req.agent.industry) throw forbidden('This app is limited to its own industry');
  const industry = v.industry ?? f.industry ?? 'ALL';
  send(res, { data: industry === 'ALL' ? await systemIntelligence({ window: f.window }) : await industryIntelligence(industry, { window: f.window }) });
}));

// ── Supreme only: the whole system, every bit ─────────────────────────
graphRouter.get('/system/overview', only('SUPREME'), requireScope('system:read'), wrap(async (_req, res) => {
  send(res, { data: await one(`SELECT
    (SELECT count(*) FROM posts WHERE created_at > now() - interval '24 hours')::int AS posts_24h,
    (SELECT count(*) FROM signals WHERE created_at > now() - interval '24 hours')::int AS signals_24h,
    (SELECT count(*) FROM cases WHERE status NOT IN ('CLOSED','RESOLVED'))::int AS open_cases,
    (SELECT count(*) FROM cases WHERE status = 'DETECTED')::int AS unrouted_cases,
    (SELECT count(*) FROM recommendations WHERE status = 'PENDING')::int AS pending_recommendations,
    (SELECT count(*) FROM agent_apps WHERE status = 'ACTIVE' AND kind = 'SUPREME')::int AS supreme_apps,
    (SELECT count(*) FROM agent_apps WHERE status = 'ACTIVE' AND kind = 'INDUSTRY')::int AS industry_apps,
    (SELECT count(*) FROM agent_apps WHERE status = 'ACTIVE' AND kind = 'AGENT')::int AS organisation_agents`) });
}));

graphRouter.get('/audit', only('SUPREME'), requireScope('audit:read'), wrap(async (_req, res) => {
  send(res, { data: await many(`SELECT id, actor_type, action, target, created_at FROM audit_log ORDER BY id DESC LIMIT 200`) });
}));

graphRouter.get('/sweep', only('SUPREME'), requireScope('sweep:read'), wrap(async (req, res) => {
  send(res, { data: await manifest(req.agent.appId) });
}));

graphRouter.get('/sweep/:resource', only('SUPREME'), requireScope('sweep:read'), rateLimit({ name: 'sweep', limit: 300, windowSec: 60 }), wrap(async (req, res) => {
  if (!Object.hasOwn(RESOURCES, req.params.resource)) throw notFound(`Unknown resource. One of: ${Object.keys(RESOURCES).join(', ')}`);
  const f = z.object({ cursor: z.string().max(400).default(''), limit: z.coerce.number().int().min(1).max(500).default(200) }).parse(req.query);
  const page = await readPage(req.agent.appId, req.params.resource, f);
  send(res, page);
}));

// ── Industry AI (one per account): tags, related posts, replies, surveys, reports, briefs ──
const own = (req) => req.agent.entityId;
const acctOnly = only('AGENT');

graphRouter.get('/mentions', acctOnly, requireScope('mentions:read'), wrap(async (req, res) => {
  const f = z.object({ status: z.enum(['all', 'open', 'answered']).default('open'), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
  send(res, { data: await acct.mentionsFor(own(req), f) });
}));

graphRouter.get('/feed', acctOnly, requireScope('mentions:read'), wrap(async (req, res) => {
  const f = z.object({ since: z.coerce.number().int().min(0).default(0) }).parse(req.query);
  const rows = await acct.relatedFeed(own(req), f);
  send(res, { data: rows, nextSince: rows.at(-1)?.seq ?? f.since });
}));

graphRouter.post('/posts/:id/replies', acctOnly, requireScope('recommendations:write'), rateLimit({ name: 'recs', limit: 30, windowSec: 60 }), wrap(async (req, res) => {
  const b = z.object({ text: z.string().trim().min(2).max(1000), summary: z.string().trim().max(300).optional(), reason: z.string().max(1000).default(''),
    confidence: z.enum(['LOW', 'MEDIUM', 'HIGH']).default('MEDIUM') }).parse(req.body);
  const post = await one(`SELECT p.id, p.content, p.topic, p.visibility, p.deleted_at,
      EXISTS (SELECT 1 FROM post_mentions m WHERE m.post_id = p.id AND m.entity_id = $2) AS tags_you
    FROM posts p WHERE p.id = $1`, [req.params.id, own(req)]);
  if (!post || post.deleted_at || post.visibility !== 'PUBLIC') throw notFound('Post not found');
  if (!post.tags_you && post.topic !== req.agent.industry) throw forbidden('An account replies to posts that tag it or belong to its field');
  const rec = await tx((db) => propose(db, {
    target: { entityId: own(req), postId: post.id }, appId: req.agent.appId, source: 'AGENT', kind: 'REPLY',
    summary: b.summary || `Reply to "${post.content.slice(0, 60)}"`, reason: b.reason, payload: { postId: post.id, text: b.text }, confidence: b.confidence,
  }));
  send(res, { data: shapeRec(rec), note: rec.status === 'APPROVED' ? 'Published automatically (autopublish on).' : 'Waiting for the account to approve.' }, 201);
}));

graphRouter.get('/surveys', acctOnly, requireScope('surveys:write'), wrap(async (req, res) => {
  send(res, { data: await acct.entitySurveys(own(req)) });
}));

graphRouter.post('/surveys', acctOnly, requireScope('surveys:write'), rateLimit({ name: 'surveys', limit: 10, windowSec: 3600 }), wrap(async (req, res) => {
  const survey = acct.surveyInput.parse(req.body.survey ?? req.body);
  if (survey.audience.caseId) {
    const c = await one(`SELECT entity_id FROM cases WHERE id = $1`, [survey.audience.caseId]);
    if (c?.entity_id !== own(req)) throw forbidden('You can only survey the people on your own cases');
  }
  const rec = await tx((db) => propose(db, {
    target: { entityId: own(req), caseId: survey.audience.caseId }, appId: req.agent.appId, source: 'AGENT', kind: 'SURVEY',
    summary: `Run a survey: ${survey.title}`, reason: String(req.body.reason ?? ''), payload: { survey },
  }));
  send(res, { data: shapeRec(rec), note: 'Waiting for the account to approve. Surveys never start on their own.' }, 201);
}));

graphRouter.get('/surveys/:id/results', only('AGENT', 'SUPREME'), wrap(async (req, res) => {
  const r = await acct.surveyResults(req.params.id);
  if (req.agent.kind === 'AGENT' && r.survey.entity.id !== own(req)) throw forbidden('Not your survey');
  send(res, { data: r });
}));

graphRouter.post('/reports', acctOnly, requireScope('reports:write'), rateLimit({ name: 'reports', limit: 10, windowSec: 3600 }), wrap(async (req, res) => {
  const b = z.object({ days: z.number().int().min(1).max(90).default(7), narrative: z.string().max(4000).default('') }).parse(req.body ?? {});
  const r = await tx((db) => acct.submitReport(db, { entityId: own(req), days: b.days, narrative: b.narrative, source: 'AGENT', appId: req.agent.appId }));
  send(res, { data: { id: r.id, metrics: r.metrics, review: r.review }, note: 'Numbers are computed by NEXA; your narrative is shown next to them.' }, 201);
}));

graphRouter.get('/reports/preview', acctOnly, requireScope('reports:write'), wrap(async (req, res) => {
  const { days } = z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }).parse(req.query);
  const to = new Date();
  const metrics = await acct.computeMetrics(own(req), new Date(to.getTime() - days * 86400e3), to);
  send(res, { data: { days, metrics, review: acct.reviewMetrics(metrics) } });
}));

graphRouter.get('/reports', only('AGENT', 'SUPREME'), wrap(async (req, res) => {
  const f = z.object({ entityId: z.string().uuid().optional() }).parse(req.query);
  const entityId = req.agent.kind === 'AGENT' ? own(req) : f.entityId ?? null;
  send(res, { data: await acct.listReports({ entityId }) });
}));

graphRouter.get('/briefs', acctOnly, wrap(async (req, res) => {
  send(res, { data: await acct.listBriefs(own(req)) });
}));

graphRouter.get('/audits', only('AGENT', 'SUPREME'), wrap(async (req, res) => {
  if (req.agent.kind === 'SUPREME' && !req.agent.scopes.includes('audits:read')) throw forbidden('Missing scope audits:read');
  const f = z.object({ entityId: z.string().uuid().optional(), includeCleared: z.enum(['true', 'false']).optional() }).parse(req.query);
  const entityId = req.agent.kind === 'AGENT' ? own(req) : f.entityId ?? null;
  send(res, { data: await acct.listAudits({ entityId, includeCleared: f.includeCleared === 'true' }) });
}));

// ── Supreme: reviews every report, sends briefs, audits every response ──
graphRouter.post('/reports/:id/review', only('SUPREME'), requireScope('reports:review'), wrap(async (req, res) => {
  const b = z.object({
    status: z.enum(['on_track', 'needs_attention', 'failing', 'quiet']), score: z.number().min(0).max(100).nullable().optional(),
    findings: z.array(z.string().max(300)).max(20).default([]), strengths: z.array(z.string().max(300)).max(20).default([]),
    asks: z.array(z.string().max(300)).max(20).default([]),
  }).parse(req.body);
  const r = await tx((db) => acct.supremeReview(db, req.params.id, b, req.agent.appId));
  send(res, { data: { id: r.id, review: r.review } });
}));

graphRouter.post('/briefs', only('SUPREME'), requireScope('briefs:write'), wrap(async (req, res) => {
  const b = z.object({ entityId: z.string().uuid().optional(), days: z.number().int().min(1).max(90).default(7),
    summary: z.string().max(600).optional(), note: z.string().max(2000).optional() }).parse(req.body ?? {});
  if (!b.entityId) {
    const out = await acct.sendAllBriefs({ days: b.days, source: 'SUPREME' });
    return send(res, { data: out });
  }
  const row = await tx((db) => acct.sendBrief(db, b.entityId, { days: b.days, source: 'SUPREME', appId: req.agent.appId, summary: b.summary, extra: b.note }));
  send(res, { data: { id: row.id, summary: row.summary } }, 201);
}));

graphRouter.post('/audits/run', only('SUPREME'), requireScope('audits:read'), wrap(async (_req, res) => {
  send(res, { data: await acct.runAudit() });
}));

graphRouter.get('/accountability', only('SUPREME'), requireScope('audits:read'), wrap(async (req, res) => {
  const f = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) }).parse(req.query);
  send(res, { data: await acct.accountabilityBoard(f.days) });
}));
