import { Router } from 'express';
import { z } from 'zod';
import { many, one, tx } from '../db/pool.js';
import { decodeCursor, encodeCursor, send, wrap } from '../lib/http.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { requireUser } from '../auth/middleware.js';
import { rateLimit } from '../lib/ratelimit.js';
import { INDUSTRIES } from '../intelligence/lens.js';
import { attachSignal } from '../intelligence/aggregate.js';
import { publish } from '../realtime/bus.js';
import { caseWebhookView, CASE_FIELDS, recordFeedback, shapeCase } from '../services/cases.js';
import { pulse, responsiveness } from '../intelligence/pulse.js';

export const civicRouter = Router();

export const signalInput = z.object({
  id: z.string().uuid(),
  postId: z.string().uuid().nullish(),
  category: z.enum(INDUSTRIES),
  severity: z.enum(['LOW', 'MODERATE', 'HIGH', 'CRITICAL']).default('MODERATE'),
  title: z.string().trim().min(3).max(120),
  summary: z.string().trim().max(1000).default(''),
  place: z.string().trim().max(80).default(''),
  lat: z.number().min(-90).max(90).nullish(),
  lng: z.number().min(-180).max(180).nullish(),
  visibility: z.enum(['PUBLIC', 'RESTRICTED']).default('PUBLIC'),
});

/** Shared by REST and sync push. Idempotent on signal id; one signal per post. */
export async function createSignal(db, input, reporter, { isDemo = false } = {}) {
  const existing = await db.one('SELECT id, case_id FROM signals WHERE id = $1', [input.id]);
  if (existing) return { signal: existing, created: false };
  if (input.postId) {
    const post = await db.one('SELECT id, author_id, author_device_id FROM posts WHERE id = $1 AND deleted_at IS NULL', [input.postId]);
    if (!post) throw unprocessable('The post for this signal has not synced yet');
    const dup = await db.one('SELECT id FROM signals WHERE post_id = $1', [input.postId]);
    if (dup) throw conflict('This post is already a signal', { signalId: dup.id });
  }
  const signal = await db.one(`INSERT INTO signals (id, post_id, reporter_id, reporter_device_id, category, severity, title, summary, place, lat, lng, visibility, is_demo)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    [input.id, input.postId ?? null, reporter.userId ?? null, reporter.deviceId ?? null, input.category, input.severity,
      input.title, input.summary, input.place, input.lat ?? null, input.lng ?? null, input.visibility, isDemo]);
  const { caseRow, created } = await attachSignal(db, signal);
  await publish(db, 'signal.created', {
    id: signal.id, case_id: caseRow.id, category: signal.category, severity: signal.severity, title: signal.title,
    summary: signal.summary, place: signal.place, lat: signal.lat, lng: signal.lng, entity_id: caseRow.entity_id,
  }, { live: { audience: 'admin' } });
  await publish(db, created ? 'case.created' : 'case.updated', caseWebhookView(caseRow), { live: { audience: 'public' } });
  return { signal: { ...signal, case_id: caseRow.id }, created: true, caseRow };
}

civicRouter.post('/signals', requireUser, rateLimit({ name: 'signal', limit: 20, windowSec: 3600 }), wrap(async (req, res) => {
  const input = signalInput.parse(req.body);
  const out = await tx((db) => createSignal(db, input, { userId: req.user.id, deviceId: req.get('x-device-id') }));
  send(res, { signalId: out.signal.id, caseId: out.signal.case_id, created: out.created, case: out.caseRow ? shapeCase(out.caseRow) : null }, out.created ? 201 : 200);
}));

civicRouter.get('/signals/mine', requireUser, wrap(async (req, res) => {
  const rows = await many(`SELECT s.id, s.title, s.category, s.severity, s.created_at, ${CASE_FIELDS}
    FROM signals s JOIN cases c ON c.id = s.case_id LEFT JOIN entities e ON e.id = c.entity_id
    WHERE s.reporter_id = $1 ORDER BY s.created_at DESC LIMIT 100`, [req.user.id]);
  send(res, { items: rows.map((r) => ({ signalId: r.id, signalTitle: r.title, case: shapeCase(r) })) });
}));

civicRouter.get('/cases', wrap(async (req, res) => {
  const f = z.object({ status: z.string().optional(), category: z.enum(INDUSTRIES).optional(), cursor: z.string().optional(), open: z.enum(['1', '0']).optional() }).parse(req.query);
  const c = decodeCursor(f.cursor);
  const rows = await many(`SELECT ${CASE_FIELDS}, c.updated_at::text AS cur FROM cases c LEFT JOIN entities e ON e.id = c.entity_id
    WHERE ($1::text IS NULL OR c.status = $1) AND ($2::text IS NULL OR c.category = $2)
      AND ($3::text IS NULL OR ($3 = '1' AND c.status NOT IN ('CLOSED','RESOLVED')))
      AND ($4::text IS NULL OR (c.updated_at, c.id) < ($4::timestamptz, $5::uuid))
    ORDER BY c.updated_at DESC, c.id DESC LIMIT 31`, [f.status ?? null, f.category ?? null, f.open ?? null, c?.t ?? null, c?.id ?? null]);
  const page = rows.slice(0, 30);
  send(res, { items: page.map(shapeCase), nextCursor: rows.length > 30 ? encodeCursor({ t: page.at(-1).cur, id: page.at(-1).id }) : null });
}));

civicRouter.get('/cases/:id', wrap(async (req, res) => {
  const c = await one(`SELECT ${CASE_FIELDS} FROM cases c LEFT JOIN entities e ON e.id = c.entity_id WHERE c.id = $1`, [req.params.id]);
  if (!c) throw notFound('Case not found');
  const [timeline, reports, tally, mine] = await Promise.all([
    many(`SELECT id, kind, actor_type, actor_label, message, created_at FROM case_events WHERE case_id = $1 AND public ORDER BY id`, [c.id]),
    // reporter identities are never exposed here — only the public post text, if any
    many(`SELECT s.id, s.title, s.severity, s.place, s.created_at, p.id AS post_id, p.content
      FROM signals s LEFT JOIN posts p ON p.id = s.post_id AND p.visibility = 'PUBLIC' AND p.deleted_at IS NULL
      WHERE s.case_id = $1 AND s.visibility = 'PUBLIC' ORDER BY s.created_at LIMIT 50`, [c.id]),
    one(`SELECT count(*) FILTER (WHERE verdict='YES')::int AS yes, count(*) FILTER (WHERE verdict='PARTIAL')::int AS partial,
      count(*) FILTER (WHERE verdict='NO')::int AS no, count(*) FILTER (WHERE verdict='UNSURE')::int AS unsure FROM feedback WHERE case_id = $1`, [c.id]),
    req.user ? one('SELECT verdict FROM feedback WHERE case_id = $1 AND user_id = $2', [c.id, req.user.id]) : null,
  ]);
  send(res, {
    case: shapeCase(c),
    timeline: timeline.map((e) => ({ id: e.id, kind: e.kind, actor: { type: e.actor_type, label: e.actor_label }, message: e.message, at: e.created_at })),
    reports: reports.map((r) => ({ id: r.id, title: r.title, severity: r.severity, place: r.place, postId: r.post_id, excerpt: r.content?.slice(0, 200) ?? null, at: r.created_at })),
    feedback: { ...tally, mine: mine?.verdict ?? null, open: ['ACTION_TAKEN', 'MONITORING', 'RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED'].includes(c.status) },
  });
}));

civicRouter.post('/cases/:id/feedback', requireUser, rateLimit({ name: 'feedback', limit: 30, windowSec: 3600 }), wrap(async (req, res) => {
  const b = z.object({ verdict: z.enum(['YES', 'PARTIAL', 'NO', 'UNSURE']), comment: z.string().max(280).optional() }).parse(req.body);
  const out = await tx((db) => recordFeedback(db, req.params.id, req.user.id, b.verdict, b.comment));
  send(res, out);
}));

// ── organisations ────────────────────────────────────────────────────
civicRouter.post('/entities/apply', requireUser, rateLimit({ name: 'apply', limit: 5, windowSec: 86400 }), wrap(async (req, res) => {
  const b = z.object({
    name: z.string().trim().min(2).max(80), industry: z.enum(INDUSTRIES),
    kind: z.enum(['COMPANY', 'NGO', 'GOVERNMENT', 'REPRESENTATIVE', 'ORGANIZATION']).default('ORGANIZATION'),
    handle: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{3,20}$/).optional(),
    description: z.string().trim().max(500).default(''), serviceArea: z.string().trim().max(120).default(''),
    website: z.string().trim().max(200).default(''),
  }).parse(req.body);
  const pending = await one(`SELECT id FROM entities WHERE owner_id = $1 AND status IN ('PENDING','VERIFIED')`, [req.user.id]);
  if (pending) throw conflict('You already have an organisation application or verified organisation');
  if (b.handle && await one(`SELECT 1 FROM entities WHERE handle = $1 UNION ALL SELECT 1 FROM users WHERE handle = $1`, [b.handle])) {
    throw conflict('That tag handle is taken');
  }
  const e = await one(`INSERT INTO entities (name, industry, kind, description, service_area, website, owner_id, handle)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, name, handle, kind, industry, status, created_at`,
    [b.name, b.industry, b.kind, b.description, b.serviceArea, b.website, req.user.id, b.handle ?? null]);
  send(res, e, 201);
}));

civicRouter.get('/entities', wrap(async (req, res) => {
  const rows = await many(`SELECT e.id, e.name, e.handle, e.industry, e.kind, e.description, e.service_area, e.website, e.is_demo, e.verified_at,
      (SELECT count(*) FROM cases c WHERE c.entity_id = e.id)::int AS cases,
      (SELECT count(*) FROM cases c WHERE c.entity_id = e.id AND c.status IN ('RESOLVED','CLOSED'))::int AS resolved,
      u.handle
    FROM entities e JOIN users u ON u.id = e.owner_id WHERE e.status = 'VERIFIED' ORDER BY e.name`);
  send(res, { items: rows });
}));

// ── transparency: aggregates only, no identities ─────────────────────
civicRouter.get('/insights/pulse', rateLimit({ name: 'pulse', limit: 60, windowSec: 60, key: (r) => r.ip }), wrap(async (req, res) => {
  const f = z.object({ window: z.enum(['24h', '7d', '30d']).default('7d'), topic: z.enum(INDUSTRIES).optional() }).parse(req.query);
  send(res, await pulse(f));
}));
civicRouter.get('/insights/responsiveness', wrap(async (_req, res) => send(res, await responsiveness())));
civicRouter.get('/trends', wrap(async (_req, res) => {
  const p = await pulse({ window: '24h' });
  send(res, { topics: p.topics.slice(0, 8), peaks: p.peaks, totals: p.totals });
}));

// ── surveys (citizens answer; each person counts once) ───────────────
civicRouter.get('/surveys', requireUser, wrap(async (req, res) => {
  const { surveysFor } = await import('../services/accountability.js');
  send(res, { items: await surveysFor(req.user.id) });
}));

civicRouter.post('/surveys/:id/responses', requireUser, rateLimit({ name: 'survey', limit: 30, windowSec: 3600 }), wrap(async (req, res) => {
  const { answerSurvey } = await import('../services/accountability.js');
  const b = z.object({ answers: z.record(z.union([z.string().max(500), z.number().int()])) }).parse(req.body);
  send(res, await tx((db) => answerSurvey(db, req.params.id, req.user.id, b.answers)), 201);
}));
