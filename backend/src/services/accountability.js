// Accounts and accountability.
//
// Every verified account (company, NGO, government office, public representative) has an Industry AI.
// This module holds what that AI and the account work with, and what Supreme does with it:
//   tags      @handle in a post reaches the tagged account; the reply goes out under the account's name
//   surveys   an account asks questions; each person answers once; results are aggregated, never named
//   reports   account → Supreme; the numbers are computed here, the narrative is the account's (or its AI's)
//   briefs    Supreme → account: what was matched to it, what is waiting, what the audit found
//   audit     Supreme checks every public response: late, stalled, broken promises, copy-paste,
//             "fixed" that the community disputes, tags left unanswered
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { many, one, q, tx } from '../db/pool.js';
import { config } from '../config.js';
import { publish } from '../realtime/bus.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../lib/errors.js';
import { notify } from './notify.js';
import { general } from '../intelligence/industry.js';

export const ACCOUNT_KINDS = ['COMPANY', 'NGO', 'GOVERNMENT', 'REPRESENTATIVE', 'ORGANIZATION'];
const OPEN = `status NOT IN ('CLOSED','RESOLVED')`;
const DAY = 86400e3;

async function notifyOperators(db, entityId, payload) {
  const ops = await db.many(`SELECT id FROM users WHERE entity_id = $1 AND role = 'VERIFIED' AND suspended_at IS NULL`, [entityId]);
  for (const o of ops) await notify(db, o.id, payload);
}
export const operatorOf = (entityId) => one(`SELECT u.id FROM entities e JOIN users u ON u.id = e.owner_id WHERE e.id = $1`, [entityId]);

// ── tags ─────────────────────────────────────────────────────────────
export const extractTags = (text) => [...new Set([...String(text ?? '').matchAll(/(^|[^a-z0-9_@])@([a-z0-9_]{3,20})\b/gi)].map((m) => m[2].toLowerCase()))];

/** Called for every new post: records which accounts it tags and tells them. */
export async function recordMentions(db, post) {
  const tags = extractTags(post.content);
  if (!tags.length || post.visibility !== 'PUBLIC') return [];
  // an account never tags itself: posts written by its own operators are skipped
  const accounts = await db.many(`SELECT id, name, handle FROM entities e WHERE handle = ANY($1) AND status = 'VERIFIED'
    AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = $2 AND u.entity_id = e.id)`, [tags, post.authorId ?? null]);
  const out = [];
  for (const e of accounts) {
    if (post.entityId === e.id) continue;
    const r = await db.one(`INSERT INTO post_mentions (post_id, entity_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING post_id`, [post.id, e.id]);
    if (!r) continue;
    out.push(e.id);
    await publish(db, 'post.mentioned', {
      post_id: post.id, entity_id: e.id, content: post.content, topic: post.topic, intent: post.intent,
      severity: post.severity, place: post.place ?? null, reply_to: post.replyTo ?? null,
    }, { live: { audience: `entity:${e.id}` } });
    await notifyOperators(db, e.id, { kind: 'MENTION', title: `You were tagged: "${post.content.slice(0, 80)}"`, ref: `post:${post.id}` });
  }
  return out;
}

/** A public reply posted under the account's name. `aiDrafted` is shown to readers. */
export async function replyAsAccount(db, { entityId, postId, text, userId, aiDrafted = false, requestId }) {
  const { createPost } = await import('./posts.js');
  const target = await db.one(`SELECT id, author_id, visibility, deleted_at FROM posts WHERE id = $1`, [postId]);
  if (!target || target.deleted_at || target.visibility !== 'PUBLIC') throw notFound('That post is not available');
  const id = randomUUID();
  await createPost(db, { id, content: String(text).slice(0, 1000), visibility: 'PUBLIC', replyTo: postId }, { userId });
  await db.q(`UPDATE posts SET entity_id = $2, ai_drafted = $3 WHERE id = $1`, [id, entityId, aiDrafted]);
  await db.q(`UPDATE post_mentions SET answered_at = now(), answer_id = $3 WHERE post_id = $1 AND entity_id = $2 AND answered_at IS NULL`, [postId, entityId, id]);
  const e = await db.one(`SELECT name FROM entities WHERE id = $1`, [entityId]);
  if (target.author_id && target.author_id !== userId) {
    await notify(db, target.author_id, { kind: 'ACCOUNT_REPLY', title: `${e.name} replied to your post`, body: String(text).slice(0, 140), ref: `post:${postId}` });
  }
  const { audit } = await import('../lib/audit.js');
  await audit(db, { actorType: 'ENTITY', actorId: userId, action: 'ACCOUNT_REPLY', target: id, meta: { entityId, replyTo: postId, aiDrafted }, requestId });
  return { id };
}

export async function mentionsFor(entityId, { status = 'all', limit = 50 } = {}) {
  return many(`SELECT m.post_id, m.created_at AS tagged_at, m.answered_at, m.answer_id,
      p.content, p.topic, p.intent, p.severity, p.signal_suggested, p.place, p.created_at, u.handle AS author_handle,
      (SELECT content FROM posts a WHERE a.id = m.answer_id) AS answer
    FROM post_mentions m JOIN posts p ON p.id = m.post_id LEFT JOIN users u ON u.id = p.author_id
    WHERE m.entity_id = $1 AND p.deleted_at IS NULL
      AND ($2 = 'all' OR ($2 = 'open' AND m.answered_at IS NULL) OR ($2 = 'answered' AND m.answered_at IS NOT NULL))
    ORDER BY m.created_at DESC LIMIT $3`, [entityId, status, limit]);
}

/** Public posts related to an account: its field, its area, or tagging it. */
export async function relatedFeed(entityId, { since = 0, limit = 200 } = {}) {
  const e = await one(`SELECT industry, service_area FROM entities WHERE id = $1`, [entityId]);
  const areas = String(e.service_area ?? '').split(/[,;+/]| and /i).map((s) => s.trim().toLowerCase()).filter((s) => s.length >= 3);
  return many(`SELECT p.id, p.seq, p.content, p.topic, p.intent, p.severity, p.sentiment, p.signal_suggested, p.place, p.via_mesh, p.created_at,
      u.handle AS author_handle,
      EXISTS (SELECT 1 FROM post_mentions m WHERE m.post_id = p.id AND m.entity_id = $1) AS tags_you,
      (p.topic = $2) AS in_your_field,
      (p.place IS NOT NULL AND lower(p.place) = ANY($3)) AS in_your_area
    FROM posts p LEFT JOIN users u ON u.id = p.author_id
    WHERE p.visibility = 'PUBLIC' AND p.deleted_at IS NULL AND p.seq > $4 AND p.entity_id IS DISTINCT FROM $1
      AND (p.topic = $2 OR (p.place IS NOT NULL AND lower(p.place) = ANY($3))
           OR EXISTS (SELECT 1 FROM post_mentions m WHERE m.post_id = p.id AND m.entity_id = $1))
    ORDER BY p.seq LIMIT $5`, [entityId, e.industry, areas, since, limit]);
}

// ── surveys ──────────────────────────────────────────────────────────
const question = z.discriminatedUnion('type', [
  z.object({ id: z.string().max(40).optional(), type: z.literal('CHOICE'), text: z.string().trim().min(3).max(200), options: z.array(z.string().trim().min(1).max(80)).min(2).max(8) }),
  z.object({ id: z.string().max(40).optional(), type: z.literal('RATING'), text: z.string().trim().min(3).max(200) }),
  z.object({ id: z.string().max(40).optional(), type: z.literal('TEXT'), text: z.string().trim().min(3).max(200) }),
]);
export const surveyInput = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().max(500).default(''),
  questions: z.array(question).min(1).max(10),
  audience: z.object({ caseId: z.string().uuid().optional(), place: z.string().trim().max(80).optional() }).default({}),
  closesInDays: z.number().int().min(1).max(90).default(14),
});

export async function createSurvey(db, entityId, input, { source = 'ENTITY', userId = null } = {}) {
  const s = surveyInput.parse(input);
  if (s.audience.caseId) {
    const c = await db.one(`SELECT entity_id FROM cases WHERE id = $1`, [s.audience.caseId]);
    if (!c || c.entity_id !== entityId) throw forbidden('You can only survey the people on your own cases');
  }
  const questions = s.questions.map((qq, i) => ({ ...qq, id: qq.id || `q${i + 1}` }));
  const row = await db.one(`INSERT INTO surveys (entity_id, title, description, questions, audience, source, closes_at, created_by)
    VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(days => $7::int), $8) RETURNING *`,
  [entityId, s.title, s.description, JSON.stringify(questions), s.audience, source, s.closesInDays, userId]);
  if (s.audience.caseId) {
    const reporters = await db.many(`SELECT DISTINCT reporter_id FROM signals WHERE case_id = $1 AND reporter_id IS NOT NULL`, [s.audience.caseId]);
    const e = await db.one(`SELECT name FROM entities WHERE id = $1`, [entityId]);
    for (const r of reporters) await notify(db, r.reporter_id, { kind: 'SURVEY', title: `${e.name} asks: ${s.title}`, ref: `survey:${row.id}` });
  }
  return row;
}

export const shapeSurvey = (s) => ({
  id: s.id, entity: s.entity_name ? { id: s.entity_id, name: s.entity_name, handle: s.entity_handle, kind: s.entity_kind } : { id: s.entity_id },
  title: s.title, description: s.description, questions: s.questions, audience: s.audience, status: s.status,
  source: s.source, closesAt: s.closes_at, createdAt: s.created_at, responses: s.responses ?? undefined, answered: s.answered ?? undefined,
});

const SURVEY_SELECT = `SELECT s.*, e.name AS entity_name, e.handle AS entity_handle, e.kind AS entity_kind,
  (SELECT count(*) FROM survey_responses r WHERE r.survey_id = s.id)::int AS responses`;
const isOpen = `s.status = 'OPEN' AND (s.closes_at IS NULL OR s.closes_at > now())`;

/** Open surveys a person may answer: open to all, about a case they reported, or about a place they posted from. */
export async function surveysFor(userId, db = { many }) {
  const rows = await db.many(`${SURVEY_SELECT}, EXISTS (SELECT 1 FROM survey_responses r WHERE r.survey_id = s.id AND r.user_id = $1) AS answered
    FROM surveys s JOIN entities e ON e.id = s.entity_id
    WHERE ${isOpen} AND e.status = 'VERIFIED' AND (
      s.audience = '{}'::jsonb
      OR (s.audience ? 'caseId' AND EXISTS (SELECT 1 FROM signals g WHERE g.case_id = (s.audience->>'caseId')::uuid AND g.reporter_id = $1))
      OR (s.audience ? 'place' AND NOT s.audience ? 'caseId' AND EXISTS (SELECT 1 FROM posts p WHERE p.author_id = $1 AND lower(p.place) = lower(s.audience->>'place'))))
    ORDER BY s.created_at DESC LIMIT 50`, [userId]);
  return rows.map(shapeSurvey);
}

export async function answerSurvey(db, surveyId, userId, answers) {
  const s = await db.one(`SELECT s.* FROM surveys s WHERE s.id = $1`, [surveyId]);
  if (!s) throw notFound('Survey not found');
  if (s.status !== 'OPEN' || (s.closes_at && new Date(s.closes_at) < new Date())) throw unprocessable('This survey is closed');
  const eligible = (await surveysFor(userId, db)).some((x) => x.id === surveyId);
  if (!eligible) throw forbidden('This survey is for other people');
  const clean = {};
  for (const qq of s.questions) {
    const a = answers?.[qq.id];
    if (a === undefined || a === null || a === '') continue;
    if (qq.type === 'CHOICE' && !qq.options.includes(a)) throw badRequest(`"${qq.text}": pick one of the options`);
    if (qq.type === 'RATING' && !(Number.isInteger(a) && a >= 1 && a <= 5)) throw badRequest(`"${qq.text}": rate from 1 to 5`);
    if (qq.type === 'TEXT' && (typeof a !== 'string' || a.length > 500)) throw badRequest(`"${qq.text}": up to 500 characters`);
    clean[qq.id] = qq.type === 'TEXT' ? a.trim() : a;
  }
  if (!Object.keys(clean).length) throw badRequest('Answer at least one question');
  const r = await db.one(`INSERT INTO survey_responses (survey_id, user_id, answers) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING created_at`, [surveyId, userId, clean]);
  if (!r) throw conflict('You already answered this survey — each person counts once');
  const n = await db.one(`SELECT count(*)::int AS n FROM survey_responses WHERE survey_id = $1`, [surveyId]);
  await publish(db, 'survey.response', { survey_id: surveyId, entity_id: s.entity_id, responses: n.n });
  return { responses: n.n };
}

/** Aggregates only — never who answered what. */
export async function surveyResults(surveyId) {
  const s = await one(`${SURVEY_SELECT} FROM surveys s JOIN entities e ON e.id = s.entity_id WHERE s.id = $1`, [surveyId]);
  if (!s) throw notFound('Survey not found');
  const rows = await many(`SELECT answers FROM survey_responses WHERE survey_id = $1 ORDER BY created_at DESC`, [surveyId]);
  const results = s.questions.map((qq) => {
    const vals = rows.map((r) => r.answers[qq.id]).filter((v) => v !== undefined);
    if (qq.type === 'CHOICE') return { ...qq, answered: vals.length, counts: Object.fromEntries(qq.options.map((o) => [o, vals.filter((v) => v === o).length])) };
    if (qq.type === 'RATING') {
      const dist = [1, 2, 3, 4, 5].map((k) => vals.filter((v) => v === k).length);
      return { ...qq, answered: vals.length, average: vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : null, distribution: dist };
    }
    return { ...qq, answered: vals.length, latest: vals.slice(0, 20) };
  });
  return { survey: shapeSurvey(s), responses: rows.length, results };
}

export async function entitySurveys(entityId) {
  return (await many(`${SURVEY_SELECT} FROM surveys s JOIN entities e ON e.id = s.entity_id WHERE s.entity_id = $1 ORDER BY s.created_at DESC LIMIT 50`, [entityId])).map(shapeSurvey);
}

export async function closeSurvey(db, surveyId, entityId) {
  const r = await db.one(`UPDATE surveys SET status = 'CLOSED', closes_at = LEAST(COALESCE(closes_at, now()), now()) WHERE id = $1 AND entity_id = $2 RETURNING id`, [surveyId, entityId]);
  if (!r) throw notFound('Survey not found');
  return r;
}

// ── progress reports (account → Supreme) ─────────────────────────────
export async function computeMetrics(entityId, from, to) {
  const m = await one(`
    WITH c AS (SELECT * FROM cases WHERE entity_id = $1),
    got AS (SELECT DISTINCT e.case_id FROM case_events e JOIN c ON c.id = e.case_id WHERE e.kind = 'ROUTED' AND e.created_at BETWEEN $2 AND $3),
    fb AS (SELECT f.case_id, count(*) FILTER (WHERE verdict = 'YES') AS yes, count(*) FILTER (WHERE verdict = 'NO') AS no
           FROM feedback f JOIN c ON c.id = f.case_id GROUP BY f.case_id)
    SELECT
      (SELECT count(*) FROM got)::int AS cases_received,
      (SELECT count(*) FROM c JOIN got ON got.case_id = c.id WHERE c.first_response_at IS NOT NULL)::int AS cases_answered,
      (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM c.first_response_at - c.created_at) / 3600)
         FROM c WHERE c.first_response_at BETWEEN $2 AND $3) AS median_hours_to_respond,
      (SELECT count(*) FROM c WHERE c.resolved_at BETWEEN $2 AND $3)::int AS cases_marked_fixed,
      (SELECT count(*) FROM c JOIN fb ON fb.case_id = c.id WHERE c.resolved_at BETWEEN $2 AND $3 AND fb.yes > fb.no)::int AS fixes_confirmed_by_people,
      (SELECT count(*) FROM c JOIN fb ON fb.case_id = c.id WHERE c.resolved_at BETWEEN $2 AND $3 AND fb.no > fb.yes AND fb.no >= 2)::int AS fixes_disputed_by_people,
      (SELECT count(*) FROM case_events e JOIN c ON c.id = e.case_id WHERE e.kind = 'REOPENED' AND e.created_at BETWEEN $2 AND $3)::int AS cases_reopened,
      (SELECT count(*) FROM c WHERE ${OPEN})::int AS open_now,
      (SELECT count(*) FROM c WHERE ${OPEN} AND c.first_response_at IS NULL AND c.created_at < now() - make_interval(hours => $4))::int AS unanswered_now,
      (SELECT count(*) FROM post_mentions WHERE entity_id = $1 AND created_at BETWEEN $2 AND $3)::int AS tags_received,
      (SELECT count(*) FROM post_mentions WHERE entity_id = $1 AND created_at BETWEEN $2 AND $3 AND answered_at IS NOT NULL)::int AS tags_answered,
      (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM answered_at - created_at) / 3600)
         FROM post_mentions WHERE entity_id = $1 AND answered_at BETWEEN $2 AND $3) AS median_hours_to_reply,
      (SELECT count(*) FROM surveys WHERE entity_id = $1 AND created_at BETWEEN $2 AND $3)::int AS surveys_started,
      (SELECT count(*) FROM survey_responses r JOIN surveys s ON s.id = r.survey_id WHERE s.entity_id = $1 AND r.created_at BETWEEN $2 AND $3)::int AS survey_answers,
      (SELECT count(*) FROM recommendations r LEFT JOIN cases x ON x.id = r.case_id
         WHERE COALESCE(x.entity_id, r.entity_id) = $1 AND r.source = 'AGENT' AND r.created_at BETWEEN $2 AND $3)::int AS ai_proposals,
      (SELECT count(*) FROM recommendations r LEFT JOIN cases x ON x.id = r.case_id
         WHERE COALESCE(x.entity_id, r.entity_id) = $1 AND r.source = 'AGENT' AND r.status = 'APPROVED' AND r.decided_at BETWEEN $2 AND $3)::int AS ai_proposals_approved,
      (SELECT count(*) FROM posts WHERE entity_id = $1 AND ai_drafted AND created_at BETWEEN $2 AND $3)::int AS ai_drafted_replies,
      (SELECT count(*) FROM response_audits WHERE entity_id = $1 AND cleared_at IS NULL AND severity = 'FAIL')::int AS audit_fail_open,
      (SELECT count(*) FROM response_audits WHERE entity_id = $1 AND cleared_at IS NULL AND severity = 'WARN')::int AS audit_warn_open`,
  [entityId, from, to, config.unheardAfterHours]);
  const round = (v) => (v == null ? null : Math.round(v * 10) / 10);
  return { ...m, median_hours_to_respond: round(m.median_hours_to_respond), median_hours_to_reply: round(m.median_hours_to_reply) };
}

/** Supreme's built-in review: the same rules for every account, whatever kind it is. */
export function reviewMetrics(m) {
  const activity = m.cases_received + m.open_now + m.tags_received;
  if (activity < 2) return { status: 'quiet', score: null, findings: ['Not enough activity in this period to judge.'], strengths: [], asks: [] };
  let score = 100;
  const findings = []; const strengths = []; const asks = [];
  if (m.unanswered_now) { score -= Math.min(40, m.unanswered_now * 8); findings.push(`${m.unanswered_now} case(s) have had no answer for over ${config.unheardAfterHours} hours.`); asks.push('Answer the unanswered cases first.'); }
  if (m.fixes_disputed_by_people) { score -= m.fixes_disputed_by_people * 10; findings.push(`${m.fixes_disputed_by_people} fix(es) were disputed by the people who reported them.`); asks.push('Go back to the disputed fixes.'); }
  if (m.cases_reopened) { score -= m.cases_reopened * 6; findings.push(`${m.cases_reopened} case(s) were reopened.`); }
  const unansweredTags = m.tags_received - m.tags_answered;
  if (unansweredTags > 0) { score -= Math.min(15, unansweredTags * 3); findings.push(`${unansweredTags} of ${m.tags_received} tag(s) got no reply.`); }
  if (m.audit_fail_open) { score -= m.audit_fail_open * 5; findings.push(`${m.audit_fail_open} open audit failure(s).`); }
  if (m.audit_warn_open) score -= Math.min(15, m.audit_warn_open * 2);
  if (m.median_hours_to_respond != null && m.median_hours_to_respond > config.unheardAfterHours) { score -= 10; findings.push(`Median first answer took ${m.median_hours_to_respond} h.`); }
  if (m.cases_received && m.cases_answered === m.cases_received) strengths.push('Answered every case received.');
  if (m.fixes_confirmed_by_people) strengths.push(`${m.fixes_confirmed_by_people} fix(es) confirmed by the people who reported them.`);
  if (m.tags_received && m.tags_answered === m.tags_received) strengths.push('Replied to every tag.');
  if (m.survey_answers) strengths.push(`Heard from ${m.survey_answers} people through surveys.`);
  score = Math.max(0, Math.min(100, score));
  let status = score >= 75 ? 'on_track' : score >= 50 ? 'needs_attention' : 'failing';
  // an open audit failure or a fix people dispute is never "on track", whatever the score
  if (status === 'on_track' && (m.audit_fail_open || m.fixes_disputed_by_people)) status = 'needs_attention';
  return { status, score, findings, strengths, asks };
}

export async function submitReport(db, { entityId, days = 7, narrative = '', source = 'ENTITY', appId = null, userId = null }) {
  const to = new Date();
  const from = new Date(to.getTime() - days * DAY);
  const metrics = await computeMetrics(entityId, from, to);
  const review = reviewMetrics(metrics);
  const r = await db.one(`INSERT INTO progress_reports (entity_id, period_start, period_end, metrics, narrative, source, app_id, submitted_by, review, review_source, reviewed_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'SYSTEM', now()) RETURNING *`,
  [entityId, from, to, metrics, String(narrative).slice(0, 4000), source, appId, userId, review]);
  await publish(db, 'report.submitted', { id: r.id, entity_id: entityId, status: review.status, score: review.score });
  return r;
}

export async function supremeReview(db, reportId, review, appId) {
  const r = await db.one(`UPDATE progress_reports SET review = $2, review_source = 'SUPREME', reviewed_at = now() WHERE id = $1 RETURNING *`,
    [reportId, { ...review, appId }]);
  if (!r) throw notFound('Report not found');
  await notifyOperators(db, r.entity_id, { kind: 'REPORT_REVIEWED', title: `Supreme reviewed your report: ${String(review.status ?? '').replace('_', ' ')}`, ref: `report:${r.id}` });
  await publish(db, 'report.reviewed', { id: r.id, entity_id: r.entity_id, status: review.status, score: review.score ?? null });
  return r;
}

export const shapeReport = (r) => ({
  id: r.id, entity: { id: r.entity_id, name: r.entity_name, kind: r.entity_kind, industry: r.entity_industry }, periodStart: r.period_start,
  periodEnd: r.period_end, metrics: r.metrics, narrative: r.narrative, source: r.source, review: r.review,
  reviewSource: r.review_source, reviewedAt: r.reviewed_at, createdAt: r.created_at,
});
export const listReports = ({ entityId = null, limit = 50 } = {}) => many(`SELECT r.*, e.name AS entity_name, e.kind AS entity_kind, e.industry AS entity_industry
  FROM progress_reports r JOIN entities e ON e.id = r.entity_id WHERE ($1::uuid IS NULL OR r.entity_id = $1)
  ORDER BY r.created_at DESC LIMIT $2`, [entityId, limit]).then((rows) => rows.map(shapeReport));

// ── Supreme briefs (Supreme → account) ───────────────────────────────
export async function buildBrief(entityId, days = 7) {
  const to = new Date();
  const from = new Date(to.getTime() - days * DAY);
  const e = await one(`SELECT id, name, kind, industry FROM entities WHERE id = $1`, [entityId]);
  const [matched, waiting, stalled, tags, surveys, findings, lastReport, sector] = await Promise.all([
    many(`SELECT c.id, c.case_no, c.title, c.place, c.severity, c.independent_reports FROM cases c
      WHERE c.entity_id = $1 AND EXISTS (SELECT 1 FROM case_events e WHERE e.case_id = c.id AND e.kind = 'ROUTED' AND e.created_at BETWEEN $2 AND $3)
      ORDER BY c.independent_reports DESC LIMIT 20`, [entityId, from, to]),
    many(`SELECT id, case_no, title, place, independent_reports, created_at FROM cases
      WHERE entity_id = $1 AND ${OPEN} AND first_response_at IS NULL ORDER BY independent_reports DESC LIMIT 20`, [entityId]),
    many(`SELECT c.id, c.case_no, c.title, c.status,
        (SELECT max(created_at) FROM case_events e WHERE e.case_id = c.id AND e.public) AS last_update
      FROM cases c WHERE c.entity_id = $1 AND c.status IN ('ACKNOWLEDGED','IN_PROGRESS','BLOCKED')
        AND (SELECT max(created_at) FROM case_events e WHERE e.case_id = c.id AND e.public) < now() - interval '7 days' LIMIT 20`, [entityId]),
    one(`SELECT count(*) FILTER (WHERE created_at BETWEEN $2 AND $3)::int AS received,
        count(*) FILTER (WHERE answered_at IS NULL)::int AS unanswered FROM post_mentions WHERE entity_id = $1`, [entityId, from, to]),
    many(`SELECT s.id, s.title, s.status, (SELECT count(*) FROM survey_responses r WHERE r.survey_id = s.id)::int AS responses
      FROM surveys s WHERE s.entity_id = $1 AND (s.status = 'OPEN' OR s.created_at > $2) ORDER BY s.created_at DESC LIMIT 10`, [entityId, from]),
    many(`SELECT check_name, severity, detail, case_id, post_id, created_at FROM response_audits
      WHERE entity_id = $1 AND cleared_at IS NULL ORDER BY CASE severity WHEN 'FAIL' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END, created_at DESC LIMIT 10`, [entityId]),
    one(`SELECT id, review, created_at FROM progress_reports WHERE entity_id = $1 ORDER BY created_at DESC LIMIT 1`, [entityId]),
    general('7d').then((g) => g.industries.find((i) => i.industry === e.industry)).catch(() => null),
  ]);
  const asks = [];
  if (waiting.length) asks.push(`Answer ${waiting.length} case(s) still waiting for a first response.`);
  if (stalled.length) asks.push(`Post an update on ${stalled.length} case(s) with no public update for a week.`);
  if (tags.unanswered) asks.push(`Reply to ${tags.unanswered} tag(s).`);
  if (!lastReport || new Date(lastReport.created_at) < from) asks.push('Send Supreme a progress report for this period.');
  if (findings.some((f) => f.severity === 'FAIL')) asks.push('Fix the audit failures listed below.');
  const content = {
    account: { id: e.id, name: e.name, kind: e.kind, industry: e.industry },
    matchedToYou: matched, waitingForYou: waiting, stalled, tags, surveys, auditFindings: findings,
    lastReview: lastReport ? { id: lastReport.id, status: lastReport.review?.status, score: lastReport.review?.score, at: lastReport.created_at } : null,
    sector: sector ? { trend: sector.trend, openCases: sector.openCases, shareOfVoice: sector.shareOfVoice } : null,
    asks,
  };
  const summary = [
    `${matched.length} new case(s) matched to ${e.name} this week`,
    waiting.length ? `${waiting.length} waiting for a first answer` : 'none waiting for a first answer',
    tags.unanswered ? `${tags.unanswered} unanswered tag(s)` : null,
    findings.length ? `${findings.length} open audit finding(s)` : 'no open audit findings',
  ].filter(Boolean).join('; ') + '.';
  return { from, to, summary, content };
}

export async function sendBrief(db, entityId, { days = 7, source = 'SYSTEM', appId = null, summary, extra } = {}) {
  const b = await buildBrief(entityId, days);
  const content = extra ? { ...b.content, fromSupreme: extra } : b.content;
  const row = await db.one(`INSERT INTO supreme_briefs (entity_id, period_start, period_end, summary, content, source, app_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [entityId, b.from, b.to, summary || b.summary, content, source, appId]);
  await notifyOperators(db, entityId, { kind: 'BRIEF', title: 'New brief from Supreme', body: row.summary.slice(0, 140), ref: `brief:${row.id}` });
  await publish(db, 'brief.created', { id: row.id, entity_id: entityId, summary: row.summary });
  return row;
}

export async function sendAllBriefs({ days = 7, source = 'SYSTEM' } = {}) {
  const accounts = await many(`SELECT id FROM entities WHERE status = 'VERIFIED' ORDER BY name`);
  let n = 0;
  for (const a of accounts) { await tx((db) => sendBrief(db, a.id, { days, source })); n++; }
  return { sent: n };
}

export const listBriefs = (entityId, limit = 20) => many(`SELECT * FROM supreme_briefs WHERE entity_id = $1 ORDER BY created_at DESC LIMIT $2`, [entityId, limit]);

// ── the audit (Supreme checks every public response) ─────────────────
const fp = (...parts) => createHash('sha1').update(parts.join('|')).digest('hex');
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const normalise = (text, c) => {
  let t = String(text).toLowerCase();
  for (const [v, tag] of [[c.title, '<title>'], [c.place, '<place>']]) if (v) t = t.replace(new RegExp(esc(String(v).toLowerCase()), 'g'), tag);
  return t.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
};

export async function runAudit({ entityId = null } = {}) {
  const hours = config.unheardAfterHours;
  const found = [];
  const add = (f) => found.push(f);
  const scope = [entityId];

  // 1. cases with no answer
  for (const c of await many(`SELECT id, entity_id, case_no, title, independent_reports, created_at FROM cases
    WHERE entity_id IS NOT NULL AND ($1::uuid IS NULL OR entity_id = $1) AND ${OPEN} AND first_response_at IS NULL
      AND created_at < now() - make_interval(hours => ${hours})`, scope)) {
    const age = Math.round((Date.now() - new Date(c.created_at)) / 3600e3);
    add({ entity_id: c.entity_id, case_id: c.id, check: 'unanswered_case', state: true, severity: age > hours * 3 ? 'FAIL' : 'WARN',
      detail: `Case #${c.case_no} "${c.title}" (${c.independent_reports} people) has no answer after ${age} h.`, data: { hours: age } });
  }
  // 2. answers that came late (history)
  for (const c of await many(`SELECT id, entity_id, case_no, extract(epoch FROM first_response_at - created_at) / 3600 AS h FROM cases
    WHERE entity_id IS NOT NULL AND ($1::uuid IS NULL OR entity_id = $1) AND first_response_at - created_at > make_interval(hours => ${hours})`, scope)) {
    add({ entity_id: c.entity_id, case_id: c.id, check: 'late_answer', severity: 'INFO',
      detail: `Case #${c.case_no} was first answered after ${Math.round(c.h)} h.`, data: { hours: Math.round(c.h) } });
  }
  // 3. promises with a deadline that passed without an update
  for (const ev of await many(`SELECT e.id, e.case_id, e.created_at, e.message, c.entity_id, c.case_no, c.status
    FROM case_events e JOIN cases c ON c.id = e.case_id
    WHERE e.actor_type = 'ENTITY' AND e.public AND e.kind IN ('RESPONSE','ACTION') AND c.entity_id IS NOT NULL AND ($1::uuid IS NULL OR c.entity_id = $1)
      AND e.message ~* 'within\\s+[0-9]+\\s*(hour|hours|hr|hrs|day|days)'`, scope)) {
    const m = ev.message.match(/within\s+(\d+)\s*(hour|hours|hr|hrs|day|days)/i);
    const deadline = new Date(ev.created_at).getTime() + Number(m[1]) * (m[2].toLowerCase().startsWith('d') ? DAY : 3600e3);
    if (deadline > Date.now() || ['RESOLVED', 'CLOSED'].includes(ev.status)) continue;
    const next = await one(`SELECT created_at FROM case_events WHERE case_id = $1 AND public AND actor_type IN ('ENTITY','ADMIN') AND id > $2 ORDER BY id LIMIT 1`, [ev.case_id, ev.id]);
    if (next && new Date(next.created_at).getTime() <= deadline) continue;
    add({ entity_id: ev.entity_id, case_id: ev.case_id, check: 'promise_missed', key: ev.id, severity: 'WARN',
      detail: `Case #${ev.case_no}: promised an update "${m[0]}" and did not post one in time.`, data: { eventId: ev.id } });
  }
  // 4. the same wording on many cases
  const answers = await many(`SELECT e.case_id, e.message, c.entity_id, c.title, c.place FROM case_events e JOIN cases c ON c.id = e.case_id
    WHERE e.actor_type = 'ENTITY' AND e.public AND e.kind = 'RESPONSE' AND c.entity_id IS NOT NULL AND ($1::uuid IS NULL OR c.entity_id = $1)`, scope);
  const groups = new Map();
  for (const a of answers) {
    const k = `${a.entity_id}|${normalise(a.message, a)}`;
    groups.set(k, [...(groups.get(k) ?? []), a.case_id]);
  }
  for (const [k, ids] of groups) {
    const distinct = [...new Set(ids)];
    if (distinct.length < 3) continue;
    const [ent] = k.split('|');
    add({ entity_id: ent, check: 'copy_paste', key: fp(k), severity: 'INFO',
      detail: `The same answer, word for word, was given on ${distinct.length} different cases.`, data: { cases: distinct.slice(0, 20) } });
  }
  // 5. "fixed" that the people who reported it dispute
  for (const c of await many(`SELECT c.id, c.entity_id, c.case_no, c.title,
      count(*) FILTER (WHERE f.verdict = 'NO')::int AS no, count(*) FILTER (WHERE f.verdict = 'YES')::int AS yes
    FROM cases c JOIN feedback f ON f.case_id = c.id
    WHERE c.entity_id IS NOT NULL AND ($1::uuid IS NULL OR c.entity_id = $1) AND c.status IN ('RESOLVED','PARTIALLY_RESOLVED','CLOSED')
    GROUP BY c.id HAVING count(*) FILTER (WHERE f.verdict = 'NO') >= 2
      AND count(*) FILTER (WHERE f.verdict = 'NO') > count(*) FILTER (WHERE f.verdict = 'YES')`, scope)) {
    add({ entity_id: c.entity_id, case_id: c.id, check: 'disputed_fix', state: true, severity: 'FAIL',
      detail: `Case #${c.case_no} is marked fixed, but ${c.no} of the people who reported it say it is not (${c.yes} say it is).`, data: { yes: c.yes, no: c.no } });
  }
  // 6. reopened after being marked fixed (history)
  for (const r of await many(`SELECT e.id, e.case_id, c.entity_id, c.case_no FROM case_events e JOIN cases c ON c.id = e.case_id
    WHERE e.kind = 'REOPENED' AND c.entity_id IS NOT NULL AND ($1::uuid IS NULL OR c.entity_id = $1)`, scope)) {
    add({ entity_id: r.entity_id, case_id: r.case_id, check: 'reopened', key: r.id, severity: 'WARN', detail: `Case #${r.case_no} was reopened after being marked fixed.` });
  }
  // 7. work that went quiet
  for (const c of await many(`SELECT c.id, c.entity_id, c.case_no, c.status,
      (SELECT max(created_at) FROM case_events e WHERE e.case_id = c.id AND e.public) AS last
    FROM cases c WHERE c.entity_id IS NOT NULL AND ($1::uuid IS NULL OR c.entity_id = $1) AND c.status IN ('ACKNOWLEDGED','IN_PROGRESS','BLOCKED')`, scope)) {
    if (!c.last || Date.now() - new Date(c.last) < 7 * DAY) continue;
    add({ entity_id: c.entity_id, case_id: c.id, check: 'stalled', state: true, severity: 'WARN',
      detail: `Case #${c.case_no} (${c.status.toLowerCase().replace('_', ' ')}) has had no public update for ${Math.round((Date.now() - new Date(c.last)) / DAY)} days.` });
  }
  // 8. tags nobody answered
  for (const m of await many(`SELECT m.post_id, m.entity_id, m.created_at, p.content FROM post_mentions m JOIN posts p ON p.id = m.post_id
    WHERE m.answered_at IS NULL AND p.deleted_at IS NULL AND ($1::uuid IS NULL OR m.entity_id = $1)
      AND (p.signal_suggested OR p.intent IN ('COMPLAINT','REQUEST','WARNING')) AND m.created_at < now() - interval '48 hours'`, scope)) {
    add({ entity_id: m.entity_id, post_id: m.post_id, check: 'unanswered_tag', state: true, severity: 'WARN',
      detail: `Tagged ${Math.round((Date.now() - new Date(m.created_at)) / 3600e3)} h ago and not answered: "${m.content.slice(0, 80)}"` });
  }

  let opened = 0;
  await tx(async (db) => {
    for (const f of found) {
      const print = fp(f.check, f.entity_id, f.case_id ?? '', f.post_id ?? '', f.key ?? '');
      f.print = print;
      const r = await db.one(`INSERT INTO response_audits (entity_id, case_id, post_id, check_name, severity, detail, data, fingerprint)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (fingerprint) DO UPDATE SET severity = EXCLUDED.severity, detail = EXCLUDED.detail, data = EXCLUDED.data, cleared_at = NULL
        RETURNING (xmax = 0) AS inserted`, [f.entity_id, f.case_id ?? null, f.post_id ?? null, f.check, f.severity, f.detail, f.data ?? {}, print]);
      if (r.inserted) opened++;
    }
    // state checks that no longer apply are cleared, never deleted
    const live = found.filter((f) => f.state).map((f) => f.print);
    await db.q(`UPDATE response_audits SET cleared_at = now()
      WHERE cleared_at IS NULL AND check_name IN ('unanswered_case','disputed_fix','stalled','unanswered_tag')
        AND ($1::uuid IS NULL OR entity_id = $1) AND NOT (fingerprint = ANY($2))`, [entityId, live]);
  });
  const open = await one(`SELECT count(*) FILTER (WHERE severity = 'FAIL')::int AS fail, count(*) FILTER (WHERE severity = 'WARN')::int AS warn,
    count(*) FILTER (WHERE severity = 'INFO')::int AS info FROM response_audits WHERE cleared_at IS NULL AND ($1::uuid IS NULL OR entity_id = $1)`, scope);
  return { checked: found.length, newFindings: opened, open };
}

export const listAudits = ({ entityId = null, includeCleared = false, limit = 200 } = {}) => many(`
  SELECT a.id, a.entity_id, e.name AS entity_name, e.kind AS entity_kind, a.case_id, c.case_no, a.post_id, a.check_name, a.severity,
    a.detail, a.data, a.created_at, a.cleared_at
  FROM response_audits a JOIN entities e ON e.id = a.entity_id LEFT JOIN cases c ON c.id = a.case_id
  WHERE ($1::uuid IS NULL OR a.entity_id = $1) AND ($2 OR a.cleared_at IS NULL)
  ORDER BY a.cleared_at NULLS FIRST, CASE a.severity WHEN 'FAIL' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END, a.created_at DESC LIMIT $3`,
[entityId, includeCleared, limit]);

/** One row per account: how it is doing, for Supreme's accountability view. Same rules for every kind. */
export async function accountabilityBoard(days = 30) {
  const to = new Date();
  const from = new Date(to.getTime() - days * DAY);
  const accounts = await many(`SELECT e.id, e.name, e.kind, e.industry, e.handle, e.ai_autopublish,
      EXISTS (SELECT 1 FROM agent_apps a WHERE a.entity_id = e.id AND a.kind = 'AGENT' AND a.status = 'ACTIVE') AS has_ai,
      (SELECT max(created_at) FROM progress_reports r WHERE r.entity_id = e.id) AS last_report,
      (SELECT max(created_at) FROM supreme_briefs b WHERE b.entity_id = e.id) AS last_brief
    FROM entities e WHERE e.status = 'VERIFIED' ORDER BY e.name`);
  const rows = [];
  for (const a of accounts) {
    const m = await computeMetrics(a.id, from, to);
    rows.push({ ...a, metrics: m, review: reviewMetrics(m) });
  }
  return { days, accounts: rows };
}

export async function scheduleAccountability({ auditMinutes, briefHours }) {
  const timers = [];
  const safe = (name, fn) => async () => {
    try { await fn(); } catch (e) { (await import('../lib/log.js')).log.error(`${name}_failed`, { message: e.message }); }
  };
  if (auditMinutes > 0) timers.push(setInterval(safe('audit', () => runAudit()), auditMinutes * 60e3));
  if (briefHours > 0) timers.push(setInterval(safe('briefs', () => sendAllBriefs()), briefHours * 3600e3));
  for (const t of timers) t.unref();
  setTimeout(safe('audit', () => runAudit()), 5000).unref();
  return () => timers.forEach(clearInterval);
}

export async function setAutopublish(entityId, value) {
  await q(`UPDATE entities SET ai_autopublish = $2 WHERE id = $1`, [entityId, Boolean(value)]);
}
