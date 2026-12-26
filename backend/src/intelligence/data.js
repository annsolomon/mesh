// Data collection and matching — what Supreme and each account see about "every bit".
//
// explore()   one query set over everything collected: posts, distinct people, reports, cases, tags,
//             survey answers, by day, hour, industry, place, intent, severity, sentiment, and the words
//             people actually use. Aggregates only — no person is ever identifiable in the output.
// matching()  every open problem and who it is matched to: the account, how fast, and for unmatched
//             problems the best candidate accounts with the reasons.
import { many, one } from '../db/pool.js';
import { config } from '../config.js';
import { INDUSTRIES } from './lens.js';
import { rankOrganisations } from './algorithms.js';

const STOPWORDS = ('the and for are but not you all any can had her was one our out day get has him his how its may new now old see two way who did '
  + 'this that with from have they will your what when where which there their them then than been were into more some such only also very '
  + 'just about again still near please today here after before over under each every other would could should because while being does '
  + 'doing done here them they our ours yours hers its let lets got getting going went come came make made take took give gave').split(' ');
const clampDays = (d) => Math.max(1, Math.min(90, Number(d) || 7));

/** Builds the WHERE clauses for posts (p) and signals (s) with one shared parameter list. */
function scope({ days, industry, place, entityId }) {
  const params = [clampDays(days), industry ?? null, place ?? null, entityId ?? null];
  const postWhere = `p.deleted_at IS NULL AND p.visibility = 'PUBLIC' AND p.created_at >= now() - make_interval(days => $1::int)
    AND ($2::text IS NULL OR p.topic = $2) AND ($3::text IS NULL OR lower(p.place) = lower($3))
    AND ($4::uuid IS NULL OR p.topic = (SELECT industry FROM entities WHERE id = $4)
         OR EXISTS (SELECT 1 FROM post_mentions m WHERE m.post_id = p.id AND m.entity_id = $4))`;
  const signalWhere = `s.created_at >= now() - make_interval(days => $1::int)
    AND ($2::text IS NULL OR s.category = $2) AND ($3::text IS NULL OR lower(s.place) = lower($3))
    AND ($4::uuid IS NULL OR s.category = (SELECT industry FROM entities WHERE id = $4))`;
  return { params, postWhere, signalWhere };
}

export async function explore(filters = {}) {
  const { params, postWhere, signalWhere } = scope(filters);
  const days = params[0];
  const [totals, daily, hourly, byIndustry, byPlace, byIntent, bySeverity, sentiment, keywords, sources] = await Promise.all([
    one(`SELECT
      (SELECT count(*) FROM posts p WHERE ${postWhere})::int AS posts,
      (SELECT count(DISTINCT COALESCE(p.author_id::text, p.author_device_id)) FROM posts p WHERE ${postWhere})::int AS people,
      (SELECT count(*) FROM posts p WHERE ${postWhere} AND p.signal_suggested)::int AS problem_posts,
      (SELECT count(*) FROM posts p WHERE ${postWhere} AND p.via_mesh)::int AS mesh_posts,
      (SELECT round(avg(p.sentiment)::numeric, 2)::float FROM posts p WHERE ${postWhere}) AS avg_sentiment,
      (SELECT count(*) FROM signals s WHERE ${signalWhere})::int AS reports,
      (SELECT count(DISTINCT COALESCE(s.reporter_id::text, s.reporter_device_id, s.id::text)) FROM signals s WHERE ${signalWhere})::int AS reporters,
      (SELECT count(DISTINCT s.case_id) FROM signals s WHERE ${signalWhere})::int AS cases,
      (SELECT count(*) FROM post_mentions m JOIN posts p ON p.id = m.post_id WHERE ${postWhere} AND ($4::uuid IS NULL OR m.entity_id = $4))::int AS tags,
      (SELECT count(*) FROM survey_responses r JOIN surveys v ON v.id = r.survey_id
        WHERE r.created_at >= now() - make_interval(days => $1::int) AND ($4::uuid IS NULL OR v.entity_id = $4))::int AS survey_answers,
      (SELECT count(*) FROM likes l JOIN posts p ON p.id = l.post_id WHERE ${postWhere})::int AS likes_not_counted`, params),
    many(`WITH d AS (SELECT generate_series(date_trunc('day', now()) - make_interval(days => $1::int - 1), date_trunc('day', now()), interval '1 day') AS day),
      pp AS (SELECT date_trunc('day', p.created_at) AS day, count(*)::int AS posts, count(DISTINCT COALESCE(p.author_id::text, p.author_device_id))::int AS people
             FROM posts p WHERE ${postWhere} GROUP BY 1),
      ss AS (SELECT date_trunc('day', s.created_at) AS day, count(*)::int AS reports FROM signals s WHERE ${signalWhere} GROUP BY 1)
      SELECT d.day, COALESCE(pp.posts, 0) AS posts, COALESCE(pp.people, 0) AS people, COALESCE(ss.reports, 0) AS reports
      FROM d LEFT JOIN pp ON pp.day = d.day LEFT JOIN ss ON ss.day = d.day ORDER BY d.day`, params),
    many(`SELECT extract(hour FROM p.created_at)::int AS hour, count(*)::int AS posts FROM posts p WHERE ${postWhere} GROUP BY 1 ORDER BY 1`, params),
    many(`SELECT p.topic AS industry, count(*)::int AS posts, count(DISTINCT COALESCE(p.author_id::text, p.author_device_id))::int AS people,
        count(*) FILTER (WHERE p.signal_suggested)::int AS problem_posts
      FROM posts p WHERE ${postWhere} GROUP BY 1 ORDER BY people DESC`, params),
    many(`SELECT p.place, count(DISTINCT COALESCE(p.author_id::text, p.author_device_id))::int AS people, count(*)::int AS posts,
        count(*) FILTER (WHERE p.signal_suggested)::int AS problem_posts,
        (SELECT count(*) FROM cases c WHERE lower(c.place) = lower(p.place) AND c.status NOT IN ('CLOSED','RESOLVED')
          AND ($2::text IS NULL OR c.category = $2))::int AS open_cases
      FROM posts p WHERE ${postWhere} AND p.place IS NOT NULL AND p.place <> '' GROUP BY p.place ORDER BY people DESC LIMIT 15`, params),
    many(`SELECT p.intent, count(*)::int AS posts FROM posts p WHERE ${postWhere} GROUP BY 1 ORDER BY 2 DESC`, params),
    many(`SELECT p.severity, count(*)::int AS posts FROM posts p WHERE ${postWhere} GROUP BY 1 ORDER BY 2 DESC`, params),
    one(`SELECT count(*) FILTER (WHERE p.sentiment < -0.2)::int AS negative, count(*) FILTER (WHERE p.sentiment BETWEEN -0.2 AND 0.2)::int AS neutral,
        count(*) FILTER (WHERE p.sentiment > 0.2)::int AS positive FROM posts p WHERE ${postWhere}`, params),
    // the words people use, counted per post (ts_stat over the same filtered posts)
    many(`SELECT word, ndoc::int AS posts FROM ts_stat(format(
        $q$SELECT to_tsvector('simple', p.content) FROM posts p WHERE p.deleted_at IS NULL AND p.visibility = 'PUBLIC'
           AND p.created_at >= now() - make_interval(days => %s) AND (%L::text IS NULL OR p.topic = %L)
           AND (%L::text IS NULL OR lower(p.place) = lower(%L))
           AND (%L::uuid IS NULL OR p.topic = (SELECT industry FROM entities WHERE id = %L::uuid)
                OR EXISTS (SELECT 1 FROM post_mentions m WHERE m.post_id = p.id AND m.entity_id = %L::uuid))$q$,
        $1::int, $2::text, $2::text, $3::text, $3::text, $4::text, $4::text, $4::text))
      WHERE length(word) > 2 AND word !~ '^[0-9]+$' AND NOT (word = ANY($5::text[])) ORDER BY ndoc DESC, word LIMIT 30`, [...params, STOPWORDS]),
    one(`SELECT count(*) FILTER (WHERE NOT p.via_mesh)::int AS online, count(*) FILTER (WHERE p.via_mesh)::int AS mesh,
        count(*) FILTER (WHERE p.signature_state = 'VALID')::int AS signed FROM posts p WHERE ${postWhere}`, params),
  ]);
  return {
    filters: { days, industry: params[1], place: params[2] },
    totals, daily, hourly: Array.from({ length: 24 }, (_, h) => ({ hour: h, posts: hourly.find((x) => x.hour === h)?.posts ?? 0 })),
    byIndustry, byPlace, byIntent, bySeverity, sentiment, keywords, sources,
    generatedAt: new Date().toISOString(),
  };
}

const CSV_TABLES = ['daily', 'byIndustry', 'byPlace', 'byIntent', 'bySeverity', 'keywords', 'hourly'];
export function toCsv(data, table) {
  if (!CSV_TABLES.includes(table)) throw new Error(`table must be one of ${CSV_TABLES.join(', ')}`);
  const rows = data[table] ?? [];
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const cell = (v) => {
    const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n');
}

// ── matching ─────────────────────────────────────────────────────────
export async function matching({ industry = null, status = 'all', limit = 150 } = {}) {
  const [problems, accounts, kpi, proposals] = await Promise.all([
    many(`SELECT c.id, c.case_no, c.title, c.category, c.severity, c.status, c.place, c.independent_reports, c.created_at,
        c.first_response_at, c.entity_id, e.name AS account_name, e.kind AS account_kind, e.handle AS account_handle,
        (SELECT min(created_at) FROM case_events ev WHERE ev.case_id = c.id AND ev.kind = 'ROUTED') AS matched_at,
        (SELECT json_agg(json_build_object('source', r.source, 'summary', r.summary, 'entityId', r.payload->>'entityId'))
          FROM recommendations r WHERE r.case_id = c.id AND r.kind = 'ROUTE' AND r.status = 'PENDING') AS proposals
      FROM cases c LEFT JOIN entities e ON e.id = c.entity_id
      WHERE c.status NOT IN ('CLOSED','RESOLVED') AND ($1::text IS NULL OR c.category = $1)
        AND ($2 = 'all' OR ($2 = 'matched' AND c.entity_id IS NOT NULL) OR ($2 = 'unmatched' AND c.entity_id IS NULL))
      ORDER BY (c.entity_id IS NULL) DESC, c.independent_reports DESC, c.created_at LIMIT $3`, [industry, status, limit]),
    many(`SELECT e.id, e.name, e.kind, e.industry, e.service_area, e.handle,
        count(c.id) FILTER (WHERE c.status NOT IN ('CLOSED','RESOLVED'))::int AS open_cases,
        count(c.id)::int AS cases_total,
        count(c.id) FILTER (WHERE c.first_response_at IS NOT NULL)::int AS responded
      FROM entities e LEFT JOIN cases c ON c.entity_id = e.id WHERE e.status = 'VERIFIED' GROUP BY e.id`),
    one(`SELECT
        (SELECT count(*) FROM cases WHERE status NOT IN ('CLOSED','RESOLVED'))::int AS open,
        (SELECT count(*) FROM cases WHERE status NOT IN ('CLOSED','RESOLVED') AND entity_id IS NOT NULL)::int AS matched,
        (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ev.created_at - c.created_at) / 3600)
          FROM cases c JOIN case_events ev ON ev.case_id = c.id AND ev.kind = 'ROUTED' WHERE ev.created_at > now() - interval '30 days') AS median_hours_to_match,
        (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM c.first_response_at - c.created_at) / 3600)
          FROM cases c WHERE c.first_response_at > now() - interval '30 days') AS median_hours_to_answer`),
    one(`SELECT count(*) FILTER (WHERE status = 'APPROVED')::int AS approved, count(*) FILTER (WHERE status = 'REJECTED')::int AS rejected,
        count(*) FILTER (WHERE status = 'PENDING')::int AS pending
      FROM recommendations WHERE kind = 'ROUTE' AND created_at > now() - interval '30 days'`),
  ]);
  const byIndustry = new Map();
  for (const a of accounts) byIndustry.set(a.industry, [...(byIndustry.get(a.industry) ?? []), { ...a, response_rate: a.cases_total ? a.responded / a.cases_total : 0 }]);
  const cap = config.industryOrgCapacity;
  const rows = problems.map((p) => {
    const base = {
      id: p.id, caseNo: p.case_no, title: p.title, industry: p.category, severity: p.severity, status: p.status, place: p.place,
      voices: p.independent_reports, openedAt: p.created_at, ageHours: Math.round((Date.now() - new Date(p.created_at)) / 3600e3),
      proposals: p.proposals ?? [],
    };
    if (p.entity_id) {
      return {
        ...base, matched: true,
        account: { id: p.entity_id, name: p.account_name, kind: p.account_kind, handle: p.account_handle },
        hoursToMatch: p.matched_at ? Math.round(((new Date(p.matched_at) - new Date(p.created_at)) / 3600e3) * 10) / 10 : null,
        hoursToAnswer: p.first_response_at ? Math.round(((new Date(p.first_response_at) - new Date(p.created_at)) / 3600e3) * 10) / 10 : null,
      };
    }
    const pool = byIndustry.get(p.category) ?? [];
    const candidates = rankOrganisations(p, pool, { capacity: cap }).slice(0, 3).map((c) => {
      const a = pool.find((x) => x.id === c.entityId);
      return { ...c, kind: a?.kind, handle: a?.handle };
    });
    return { ...base, matched: false, candidates, unserved: pool.length === 0 };
  });
  const unserved = INDUSTRIES.filter((i) => !byIndustry.has(i)).map((i) => ({
    industry: i, openProblems: rows.filter((r) => r.industry === i).length,
  })).filter((x) => x.openProblems > 0);
  return {
    kpi: {
      ...kpi, matchedShare: kpi.open ? Math.round((kpi.matched / kpi.open) * 100) / 100 : 1,
      median_hours_to_match: kpi.median_hours_to_match == null ? null : Math.round(kpi.median_hours_to_match * 10) / 10,
      median_hours_to_answer: kpi.median_hours_to_answer == null ? null : Math.round(kpi.median_hours_to_answer * 10) / 10,
      proposals,
    },
    unserved, problems: rows,
  };
}
