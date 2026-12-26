// Supreme sweep — how the Supreme level "goes through every bit".
//
// Every resource an AI is allowed to see is walkable end to end with a stable keyset cursor.
// Progress is stored per app, so Supreme (and the admin) can prove coverage: rows read in the
// current pass vs rows that exist, and how many complete passes have been made.
//
// What is *never* in a sweep, by construction (the SELECT lists below are allow-lists):
//   emails, password hashes, refresh/agent tokens, client secrets, webhook secrets,
//   device ids and public keys, reporter identities of signals, who gave which feedback,
//   bookmarks, blocks, notifications, and the text of non-public or removed posts.
import { many, one, q } from '../db/pool.js';
import { unprocessable } from '../lib/errors.js';

const enc = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
function dec(cursor) {
  if (!cursor) return null;
  try { return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { throw unprocessable('Invalid sweep cursor'); }
}

// seq/id keyed resources use a number; the rest use (created_at, id).
export const RESOURCES = {
  posts: {
    about: 'Every post and reply. Text only for public, live posts; removed/followers-only posts keep their metadata.',
    count: 'SELECT count(*)::int AS n FROM posts',
    key: 'seq',
    sql: `SELECT p.id, p.seq,
        CASE WHEN p.visibility = 'PUBLIC' AND p.deleted_at IS NULL THEN p.content END AS content,
        p.visibility, p.deleted_at IS NOT NULL AS removed, p.reply_to, p.repost_of, p.media_url, p.place, p.lat, p.lng,
        p.via_mesh, p.hop_count, p.signature_state, p.topic, p.intent, p.severity, p.sentiment, p.signal_suggested,
        p.is_demo, p.created_at, u.handle AS author_handle, p.entity_id AS account_id, p.ai_drafted,
        (SELECT count(*) FROM likes l WHERE l.post_id = p.id)::int AS likes,
        (SELECT count(*) FROM posts r WHERE r.reply_to = p.id AND r.deleted_at IS NULL)::int AS replies
      FROM posts p LEFT JOIN users u ON u.id = p.author_id
      WHERE p.seq > $1 ORDER BY p.seq LIMIT $2`,
    next: (r) => r.seq,
  },
  signals: {
    about: 'Every signal (public and restricted), without reporter identity.',
    count: 'SELECT count(*)::int AS n FROM signals',
    key: 'time',
    sql: `SELECT id, post_id, case_id, category, severity, title, summary, place, lat, lng, visibility, is_demo, created_at
      FROM signals WHERE (created_at, id) > ($1::timestamptz, $2::uuid) ORDER BY created_at, id LIMIT $3`,
  },
  cases: {
    about: 'Every case with its routing and accountability timestamps.',
    count: 'SELECT count(*)::int AS n FROM cases',
    key: 'time',
    sql: `SELECT c.id, c.case_no, c.title, c.category, c.severity, c.confidence, c.status, c.place, c.lat, c.lng,
        c.independent_reports, c.entity_id, e.name AS entity_name, c.version, c.is_demo,
        c.first_response_at, c.resolved_at, c.created_at, c.updated_at
      FROM cases c LEFT JOIN entities e ON e.id = c.entity_id
      WHERE (c.created_at, c.id) > ($1::timestamptz, $2::uuid) ORDER BY c.created_at, c.id LIMIT $3`,
  },
  case_events: {
    about: 'Every timeline entry, including internal notes and AI analysis.',
    count: 'SELECT count(*)::int AS n FROM case_events',
    key: 'seq',
    sql: `SELECT id, case_id, kind, actor_type, actor_label, message, data, public, created_at
      FROM case_events WHERE id > $1 ORDER BY id LIMIT $2`,
    next: (r) => r.id,
  },
  recommendations: {
    about: 'Every AI recommendation from every level, and how a human decided it.',
    count: 'SELECT count(*)::int AS n FROM recommendations',
    key: 'time',
    sql: `SELECT r.id, r.case_id, r.source, a.name AS app_name, a.kind AS app_kind, r.kind, r.summary, r.reason, r.payload,
        r.evidence, r.confidence, r.risk, r.status, r.decision_note, r.decided_at, r.created_at
      FROM recommendations r LEFT JOIN agent_apps a ON a.id = r.app_id
      WHERE (r.created_at, r.id) > ($1::timestamptz, $2::uuid) ORDER BY r.created_at, r.id LIMIT $3`,
  },
  feedback: {
    about: 'Community verdicts per case (tallies and comments, never who said what).',
    count: 'SELECT count(DISTINCT case_id)::int AS n FROM feedback',
    key: 'time',
    sql: `SELECT c.id AS case_id, c.case_no, c.created_at,
        count(*) FILTER (WHERE f.verdict = 'YES')::int AS yes, count(*) FILTER (WHERE f.verdict = 'PARTIAL')::int AS partial,
        count(*) FILTER (WHERE f.verdict = 'NO')::int AS no, count(*) FILTER (WHERE f.verdict = 'UNSURE')::int AS unsure,
        COALESCE(json_agg(json_build_object('verdict', f.verdict, 'comment', f.comment, 'at', f.created_at) ORDER BY f.created_at)
          FILTER (WHERE f.comment <> ''), '[]') AS comments
      FROM cases c JOIN feedback f ON f.case_id = c.id
      WHERE (c.created_at, c.id) > ($1::timestamptz, $2::uuid)
      GROUP BY c.id ORDER BY c.created_at, c.id LIMIT $3`,
    id: 'case_id',
  },
  entities: {
    about: 'Every account (company, NGO, government office, representative) in any state.',
    count: 'SELECT count(*)::int AS n FROM entities',
    key: 'time',
    sql: `SELECT id, name, handle, industry, kind, ai_autopublish, description, service_area, website, status, is_demo, created_at, verified_at
      FROM entities WHERE (created_at, id) > ($1::timestamptz, $2::uuid) ORDER BY created_at, id LIMIT $3`,
  },
  users: {
    about: 'Every account\'s public profile and activity counts. No email, password or devices.',
    count: 'SELECT count(*)::int AS n FROM users',
    key: 'time',
    sql: `SELECT u.id, u.handle, u.display_name, u.role, u.bio, u.entity_id, u.is_demo, u.suspended_at IS NOT NULL AS suspended, u.created_at,
        (SELECT count(*) FROM posts p WHERE p.author_id = u.id AND p.deleted_at IS NULL)::int AS posts,
        (SELECT count(*) FROM follows f WHERE f.followee_id = u.id)::int AS followers,
        (SELECT count(*) FROM follows f WHERE f.follower_id = u.id)::int AS following
      FROM users u WHERE (u.created_at, u.id) > ($1::timestamptz, $2::uuid) ORDER BY u.created_at, u.id LIMIT $3`,
  },
  surveys: {
    about: 'Every survey with its questions and response count (answers are aggregated per survey, never per person).',
    count: 'SELECT count(*)::int AS n FROM surveys',
    key: 'time',
    sql: `SELECT s.id, s.entity_id, s.title, s.description, s.questions, s.audience, s.status, s.source, s.closes_at, s.created_at,
        (SELECT count(*) FROM survey_responses r WHERE r.survey_id = s.id)::int AS responses
      FROM surveys s WHERE (s.created_at, s.id) > ($1::timestamptz, $2::uuid) ORDER BY s.created_at, s.id LIMIT $3`,
  },
  tags: {
    about: 'Every time a post tagged an account, and whether and when the account answered.',
    count: 'SELECT count(*)::int AS n FROM post_mentions',
    key: 'time',
    sql: `SELECT post_id || ':' || entity_id AS id, post_id, entity_id, created_at, answered_at, answer_id
      FROM post_mentions WHERE (created_at, post_id || ':' || entity_id) > ($1::timestamptz, $2::text) ORDER BY created_at, post_id || ':' || entity_id LIMIT $3`,
    idCol: 'id', textId: true,
  },
  progress_reports: {
    about: 'Every progress report an account sent Supreme, with its numbers and review.',
    count: 'SELECT count(*)::int AS n FROM progress_reports',
    key: 'time',
    sql: `SELECT id, entity_id, period_start, period_end, metrics, narrative, source, review, review_source, reviewed_at, created_at
      FROM progress_reports WHERE (created_at, id) > ($1::timestamptz, $2::uuid) ORDER BY created_at, id LIMIT $3`,
  },
  briefs: {
    about: 'Every brief Supreme sent an account.',
    count: 'SELECT count(*)::int AS n FROM supreme_briefs',
    key: 'time',
    sql: `SELECT id, entity_id, period_start, period_end, summary, content, source, read_at, created_at
      FROM supreme_briefs WHERE (created_at, id) > ($1::timestamptz, $2::uuid) ORDER BY created_at, id LIMIT $3`,
  },
  response_audits: {
    about: 'Every audit finding on an account\'s public responses, open and cleared.',
    count: 'SELECT count(*)::int AS n FROM response_audits',
    key: 'seq',
    sql: `SELECT id, entity_id, case_id, post_id, check_name, severity, detail, data, created_at, cleared_at
      FROM response_audits WHERE id > $1 ORDER BY id LIMIT $2`,
    next: (r) => r.id,
  },
  agent_apps: {
    about: 'Every connected AI at every level (no credentials).',
    count: 'SELECT count(*)::int AS n FROM agent_apps',
    key: 'time',
    sql: `SELECT id, kind, name, industry, entity_id, scopes, status, webhook_events, webhook_url IS NOT NULL AS has_webhook,
        last_seen_at, created_at
      FROM agent_apps WHERE (created_at, id) > ($1::timestamptz, $2::uuid) ORDER BY created_at, id LIMIT $3`,
  },
  audit: {
    about: 'The append-only audit log.',
    count: 'SELECT count(*)::int AS n FROM audit_log',
    key: 'seq',
    sql: `SELECT id, actor_type, action, target, meta, created_at FROM audit_log WHERE id > $1 ORDER BY id LIMIT $2`,
    next: (r) => r.id,
  },
  webhook_deliveries: {
    about: 'Delivery health for every AI webhook (no payloads).',
    count: 'SELECT count(*)::int AS n FROM webhook_deliveries',
    key: 'seq',
    sql: `SELECT d.id, d.app_id, a.kind AS app_kind, d.event, d.status, d.attempts, d.last_error, d.created_at
      FROM webhook_deliveries d JOIN agent_apps a ON a.id = d.app_id WHERE d.id > $1 ORDER BY d.id LIMIT $2`,
    next: (r) => r.id,
  },
};

export const EXCLUDED = [
  { table: 'devices', count: 'SELECT count(*)::int AS n FROM devices', reason: 'device ids and signing keys' },
  { table: 'refresh_tokens', count: 'SELECT count(*)::int AS n FROM refresh_tokens', reason: 'credentials' },
  { table: 'agent_tokens', count: 'SELECT count(*)::int AS n FROM agent_tokens', reason: 'credentials' },
  { table: 'bookmarks', count: 'SELECT count(*)::int AS n FROM bookmarks', reason: 'private to each person' },
  { table: 'blocks', count: 'SELECT count(*)::int AS n FROM blocks', reason: 'private to each person' },
  { table: 'notifications', count: 'SELECT count(*)::int AS n FROM notifications', reason: 'private to each person' },
  { table: 'idempotency_keys', count: 'SELECT count(*)::int AS n FROM idempotency_keys', reason: 'transport bookkeeping' },
];
export const EXCLUDED_FIELDS = [
  'users.email', 'users.password_hash', 'signals.reporter_id', 'signals.reporter_device_id', 'posts.author_device_id',
  'posts.signature', 'feedback.user_id', 'agent_apps.client_secret_hash', 'agent_apps.webhook_secret', 'webhook_deliveries.payload',
  'case_events.actor_id', 'audit_log.actor_id',
];

export async function readPage(appId, resource, { cursor = '', limit = 200 } = {}) {
  const r = RESOURCES[resource];
  if (!r) throw unprocessable(`Unknown resource. One of: ${Object.keys(RESOURCES).join(', ')}`);
  const c = dec(cursor);
  let rows;
  if (r.key === 'seq') {
    rows = await many(r.sql, [Number(c ?? 0), limit]);
  } else {
    // created_at::text keeps microseconds, so the cursor never re-reads or skips a row
    const idCol = r.idCol ?? r.id ?? 'id';
    const [at, id] = c ?? ['-infinity', r.textId ? '' : '00000000-0000-0000-0000-000000000000'];
    rows = await many(`SELECT x.*, x.created_at::text AS _k FROM (${r.sql}) x ORDER BY x.created_at, x.${idCol}`, [at, id, limit]);
  }
  const last = rows.at(-1);
  const nextCursor = last
    ? enc(r.key === 'seq' ? r.next(last) : [last._k, last[r.id ?? 'id']])
    : (cursor || '');
  for (const row of rows) delete row._k;
  const done = rows.length < limit;

  const state = await one(`
    INSERT INTO agent_sweep_state (app_id, resource, cursor, records, passes, completed_at, updated_at)
    VALUES ($1, $2, $3, $4, $5, CASE WHEN $6 THEN now() END, now())
    ON CONFLICT (app_id, resource) DO UPDATE SET
      cursor = CASE WHEN $6 THEN '' ELSE EXCLUDED.cursor END,
      records = CASE WHEN $7 THEN EXCLUDED.records ELSE agent_sweep_state.records + EXCLUDED.records END,
      passes = agent_sweep_state.passes + CASE WHEN $6 THEN 1 ELSE 0 END,
      completed_at = CASE WHEN $6 THEN now() ELSE agent_sweep_state.completed_at END,
      updated_at = now()
    RETURNING records, passes, completed_at`,
  [appId, resource, done ? '' : nextCursor, rows.length, done ? 1 : 0, done, !cursor]);
  return { resource, data: rows, nextCursor: done ? null : nextCursor, done, pass: { records: state.records, completedPasses: state.passes, completedAt: state.completed_at } };
}

export async function manifest(appId) {
  const [states, counts, excluded] = await Promise.all([
    many('SELECT resource, cursor, records, passes, completed_at, updated_at FROM agent_sweep_state WHERE app_id = $1', [appId]),
    Promise.all(Object.entries(RESOURCES).map(async ([name, r]) => [name, (await one(r.count)).n])),
    Promise.all(EXCLUDED.map(async (x) => ({ table: x.table, rows: (await one(x.count)).n, reason: x.reason }))),
  ]);
  const resources = counts.map(([name, total]) => {
    const s = states.find((x) => x.resource === name);
    const inProgress = Boolean(s?.cursor);
    const read = s ? Number(s.records) : 0;
    return {
      resource: name, about: RESOURCES[name].about, total,
      currentPass: { read, inProgress },
      completedPasses: s?.passes ?? 0, lastCompletedAt: s?.completed_at ?? null,
      // coverage of the latest pass: a finished pass read everything that existed at the time
      coverage: total === 0 ? 1 : Math.min(1, Math.round((read / total) * 100) / 100),
    };
  });
  const total = resources.reduce((a, r) => a + r.total, 0);
  const covered = resources.reduce((a, r) => a + Math.min(r.currentPass.read, r.total), 0);
  return {
    resources,
    coverage: total ? Math.round((covered / total) * 100) / 100 : 1,
    everyResourceSwept: resources.every((r) => r.completedPasses > 0),
    excluded: { tables: excluded, fields: EXCLUDED_FIELDS, rule: 'Private data and credentials never reach an AI, at any level.' },
    usage: 'GET /graph/v1/sweep/{resource}?limit=500 then follow nextCursor until done=true. Starting without a cursor begins a new pass.',
  };
}

export const forgetSweep = (appId) => q('DELETE FROM agent_sweep_state WHERE app_id = $1', [appId]);
