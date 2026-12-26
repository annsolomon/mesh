// Industry intelligence — the algorithms the Industry level (L2) and Supreme (L1) read.
//
// industryIntelligence(industry)  → every algorithm for one industry + platform-wide aggregates
// systemIntelligence()            → one summary row per industry + cross-industry hotspots (Supreme)
//
// Scope rule: an industry view contains raw records (cases, places) from its own industry only.
// Anything about other industries is an aggregate count, never a record.
import { many, one } from '../db/pool.js';
import { config } from '../config.js';
import { INDUSTRIES } from './lens.js';
import { pulse } from './pulse.js';
import { haversineKm, momentum } from './peaks.js';
import { classifyTrend, gapScore, rankOrganisations, similarPairs } from './algorithms.js';

export const WINDOWS = {
  '24h': { bucketHours: 6, buckets: 4 },
  '7d': { bucketHours: 24, buckets: 7 },
  '30d': { bucketHours: 120, buckets: 6 },
};
const OPEN = `status NOT IN ('CLOSED','RESOLVED')`;
const SEV_RANK = `CASE severity WHEN 'CRITICAL' THEN 4 WHEN 'HIGH' THEN 3 WHEN 'MODERATE' THEN 2 ELSE 1 END`;

export const METHODS = {
  velocity: 'Distinct reporters (signals) and distinct voices (posts) per bucket; trend = newest bucket ÷ mean of earlier buckets (≥2 emerging, ≥1.3 growing, ≤0.5 declining). Under 3 in total = low_volume.',
  hotPlaces: 'Places ranked by distinct voices in the window, with open case counts.',
  demandSupply: 'Demand = open cases (with the people behind them). Supply = spare capacity of verified organisations (INDUSTRY_ORG_CAPACITY open cases each). Gap 0 covered, 0.4 or more undersupplied, 0.75 or more high opportunity.',
  recurring: 'Same place (exact name), same industry, ≥2 cases within RECURRING_WINDOW_DAYS, or any reopened case. A prompt to look for a systemic cause, not a finding.',
  similarCases: 'TF-IDF cosine similarity of open case titles + report text (≥ SIMILARITY_THRESHOLD). Signals only auto-group within 3 km / 72 h; this catches the same problem further apart.',
  crossIndustry: 'Places where cases from two or more industries co-occur. Co-occurrence, never causation.',
  routing: 'Unrouted open cases, each with verified organisations ranked by service-area match, spare capacity and response record.',
  organisations: 'Context for the industry, not a ranking of organisations.',
  general: 'Platform-wide aggregates across every industry. Counts only — no other industry\'s records.',
};

function bucketExpr(col) {
  // bucket index 0..n-1 (oldest → newest) for rows inside the window
  return `LEAST(floor(extract(epoch FROM ${col} - (now() - make_interval(hours => $2::int * $3::int))) / ($2::int * 3600))::int, $3::int - 1)`;
}

function series(rows, n, key = 'n') {
  const out = Array(n).fill(0);
  for (const r of rows) if (r.b >= 0 && r.b < n) out[r.b] += r[key];
  return out;
}

async function velocity(industry, w) {
  const p = [industry, w.bucketHours, w.buckets];
  const [sig, pst, places] = await Promise.all([
    many(`SELECT ${bucketExpr('created_at')} AS b, count(DISTINCT COALESCE(reporter_id::text, reporter_device_id, id::text))::int AS n
      FROM signals WHERE category = $1 AND created_at >= now() - make_interval(hours => $2::int * $3::int) GROUP BY 1`, p),
    many(`SELECT ${bucketExpr('created_at')} AS b, count(DISTINCT COALESCE(author_id::text, author_device_id))::int AS n
      FROM posts WHERE topic = $1 AND deleted_at IS NULL AND visibility = 'PUBLIC' AND reply_to IS NULL
        AND created_at >= now() - make_interval(hours => $2::int * $3::int) GROUP BY 1`, p),
    many(`SELECT place, ${bucketExpr('created_at')} AS b, count(DISTINCT COALESCE(reporter_id::text, reporter_device_id, id::text))::int AS n
      FROM signals WHERE category = $1 AND place <> '' AND created_at >= now() - make_interval(hours => $2::int * $3::int) GROUP BY 1, 2`, p),
  ]);
  const reporters = series(sig, w.buckets);
  const voices = series(pst, w.buckets);
  const byPlace = new Map();
  for (const r of places) byPlace.set(r.place, [...(byPlace.get(r.place) ?? []), r]);
  const placeTrends = [...byPlace.entries()].map(([place, rows]) => {
    const s = series(rows, w.buckets);
    return { place, series: s, total: s.reduce((a, b) => a + b, 0), trend: classifyTrend(s) };
  }).filter((x) => ['emerging', 'growing'].includes(x.trend)).sort((a, b) => b.series.at(-1) - a.series.at(-1)).slice(0, 10);
  return {
    bucketHours: w.bucketHours,
    reporters, voices,
    trend: classifyTrend(reporters.map((x, i) => x + voices[i])),
    reportTrend: classifyTrend(reporters),
    conversationTrend: classifyTrend(voices),
    risingPlaces: placeTrends,
  };
}

async function hotPlaces(industry, hours) {
  return many(`
    WITH v AS (
      SELECT place, COALESCE(author_id::text, author_device_id) AS voice FROM posts
      WHERE topic = $1 AND deleted_at IS NULL AND visibility = 'PUBLIC' AND place IS NOT NULL AND place <> ''
        AND created_at >= now() - make_interval(hours => $2::int)
      UNION ALL
      SELECT place, COALESCE(reporter_id::text, reporter_device_id, id::text) FROM signals
      WHERE category = $1 AND place <> '' AND created_at >= now() - make_interval(hours => $2::int)
    )
    SELECT v.place, count(DISTINCT v.voice)::int AS voices,
      (SELECT count(*) FROM cases c WHERE c.category = $1 AND c.${OPEN} AND lower(c.place) = lower(v.place))::int AS open_cases
    FROM v GROUP BY v.place ORDER BY voices DESC, v.place LIMIT 10`, [industry, hours]);
}

async function organisations(industry) {
  const rows = await many(`
    SELECT e.id, e.name, e.service_area, e.is_demo,
      count(c.id) FILTER (WHERE c.status NOT IN ('CLOSED','RESOLVED'))::int AS open_cases,
      count(c.id)::int AS cases_total,
      count(c.id) FILTER (WHERE c.first_response_at IS NOT NULL)::int AS responded,
      count(c.id) FILTER (WHERE c.status IN ('RESOLVED','CLOSED'))::int AS resolved,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM c.first_response_at - c.created_at) / 3600) AS median_h
    FROM entities e LEFT JOIN cases c ON c.entity_id = e.id
    WHERE e.status = 'VERIFIED' AND e.industry = $1
    GROUP BY e.id ORDER BY e.name`, [industry]);
  return rows.map((o) => ({
    ...o,
    response_rate: o.cases_total ? Math.round((o.responded / o.cases_total) * 100) / 100 : 0,
    resolution_rate: o.cases_total ? Math.round((o.resolved / o.cases_total) * 100) / 100 : 0,
  }));
}

function demandSupply(demand, orgs) {
  const cap = config.industryOrgCapacity;
  const remaining = orgs.reduce((a, o) => a + Math.max(cap - o.open_cases, 0), 0);
  // demand and supply are both measured in open cases; `affected` shows the people behind them
  const g = gapScore({ affected: demand.open_cases, organisations: orgs.length, remainingCapacity: remaining });
  return {
    openCases: demand.open_cases, affected: demand.affected, places: demand.places, unrouted: demand.unrouted, severe: demand.severe,
    organisations: orgs.length, capacityPerOrganisation: cap, totalCapacity: orgs.length * cap, remainingCapacity: remaining,
    gapScore: g.score, label: g.label,
  };
}

const DEMAND_SQL = (where) => `SELECT count(*)::int AS open_cases, COALESCE(sum(independent_reports), 0)::int AS affected,
  count(DISTINCT lower(place)) FILTER (WHERE place <> '')::int AS places,
  count(*) FILTER (WHERE entity_id IS NULL)::int AS unrouted,
  count(*) FILTER (WHERE severity IN ('HIGH','CRITICAL'))::int AS severe
  FROM cases WHERE ${OPEN} ${where}`;

async function recurring(industry) {
  const rows = await many(`
    SELECT min(place) AS place, count(*)::int AS cases,
      count(*) FILTER (WHERE status = 'REOPENED')::int AS reopened,
      count(*) FILTER (WHERE ${OPEN})::int AS open,
      json_agg(json_build_object('id', id, 'caseNo', case_no, 'title', title, 'status', status, 'createdAt', created_at) ORDER BY created_at) AS items
    FROM cases
    WHERE category = $1 AND place <> '' AND created_at >= now() - make_interval(days => $2::int)
    GROUP BY lower(trim(place))
    HAVING count(*) >= 2 OR count(*) FILTER (WHERE status = 'REOPENED') > 0
    ORDER BY cases DESC, reopened DESC LIMIT 20`, [industry, config.recurringWindowDays]);
  return rows.map((r) => ({ ...r, windowDays: config.recurringWindowDays }));
}

async function similarCases(industry) {
  const rows = await many(`
    SELECT c.id, c.case_no, c.title, c.place, c.lat, c.lng, c.status, c.entity_id,
      c.title || ' ' || COALESCE(string_agg(s.title || ' ' || s.summary, ' '), '') AS text
    FROM cases c LEFT JOIN signals s ON s.case_id = c.id AND s.visibility = 'PUBLIC'
    WHERE c.category = $1 AND c.${OPEN}
    GROUP BY c.id ORDER BY c.updated_at DESC LIMIT 200`, [industry]);
  const pick = (c) => ({ id: c.id, caseNo: c.case_no, title: c.title, place: c.place, status: c.status, routed: Boolean(c.entity_id) });
  return similarPairs(rows, { text: (c) => c.text, threshold: config.similarityThreshold }).map((p) => ({
    a: pick(p.a), b: pick(p.b), similarity: p.similarity,
    distanceKm: p.a.lat != null && p.b.lat != null ? Math.round(haversineKm(p.a, p.b) * 10) / 10 : null,
  }));
}

/** Places with cases from ≥2 industries. industry=null → every hotspot (Supreme). */
export async function crossIndustry(industry = null) {
  return many(`
    WITH per AS (
      SELECT lower(trim(place)) AS k, min(place) AS place, category, count(*)::int AS n
      FROM cases WHERE place <> '' AND created_at >= now() - make_interval(days => $2::int)
      GROUP BY 1, category
    )
    SELECT min(place) AS place, json_object_agg(category, n) AS industries, sum(n)::int AS total_cases, count(*)::int AS num_industries
    FROM per GROUP BY k
    HAVING count(*) >= 2 AND ($1::text IS NULL OR bool_or(category = $1))
    ORDER BY num_industries DESC, total_cases DESC LIMIT 20`, [industry, config.recurringWindowDays]);
}

async function routing(industry, orgs) {
  // problems still waiting for an account, newest and most urgent first, skipping the ones a
  // person already has a routing proposal for (so a backlog never hides the new arrivals)
  const unrouted = await many(`
    SELECT id, case_no, title, severity, place, independent_reports, created_at FROM cases c
    WHERE category = $1 AND entity_id IS NULL AND status IN ('DETECTED','VERIFYING')
      AND NOT EXISTS (SELECT 1 FROM recommendations r WHERE r.case_id = c.id AND r.kind = 'ROUTE' AND r.status = 'PENDING')
    ORDER BY ${SEV_RANK} DESC, independent_reports DESC, created_at DESC LIMIT 50`, [industry]);
  return unrouted.map((c) => ({
    case: { id: c.id, caseNo: c.case_no, title: c.title, severity: c.severity, place: c.place, independentReports: c.independent_reports, createdAt: c.created_at },
    candidates: rankOrganisations(c, orgs, { capacity: config.industryOrgCapacity }).slice(0, 3),
  }));
}

/** Aggregates for every industry — counts only. */
export async function general(windowKey = '7d') {
  const w = WINDOWS[windowKey] ?? WINDOWS['7d'];
  const p = [INDUSTRIES, w.bucketHours, w.buckets];
  const [sig, pst, cases] = await Promise.all([
    many(`SELECT category AS k, ${bucketExpr('created_at')} AS b, count(DISTINCT COALESCE(reporter_id::text, reporter_device_id, id::text))::int AS n
      FROM signals WHERE category = ANY($1) AND created_at >= now() - make_interval(hours => $2::int * $3::int) GROUP BY 1, 2`, p),
    many(`SELECT topic AS k, ${bucketExpr('created_at')} AS b, count(DISTINCT COALESCE(author_id::text, author_device_id))::int AS n
      FROM posts WHERE topic = ANY($1) AND deleted_at IS NULL AND visibility = 'PUBLIC' AND reply_to IS NULL
        AND created_at >= now() - make_interval(hours => $2::int * $3::int) GROUP BY 1, 2`, p),
    many(`SELECT category AS k, count(*)::int AS open_cases, count(*) FILTER (WHERE entity_id IS NULL)::int AS unrouted,
      COALESCE(sum(independent_reports), 0)::int AS affected FROM cases WHERE ${OPEN} GROUP BY 1`),
  ]);
  const rows = INDUSTRIES.map((industry) => {
    const s = series(sig.filter((r) => r.k === industry), w.buckets);
    const v = series(pst.filter((r) => r.k === industry), w.buckets);
    const combined = s.map((x, i) => x + v[i]);
    const c = cases.find((r) => r.k === industry) ?? { open_cases: 0, unrouted: 0, affected: 0 };
    const half = Math.floor(w.buckets / 2);
    const recent = combined.slice(half).reduce((a, b) => a + b, 0);
    const earlier = combined.slice(0, half).reduce((a, b) => a + b, 0);
    return {
      industry, voices: v.reduce((a, b) => a + b, 0), reporters: s.reduce((a, b) => a + b, 0),
      openCases: c.open_cases, unrouted: c.unrouted, affected: c.affected,
      trend: classifyTrend(combined), momentum: momentum(recent, earlier), series: combined,
    };
  });
  const totalVoices = rows.reduce((a, r) => a + r.voices + r.reporters, 0) || 1;
  rows.forEach((r) => { r.shareOfVoice = Math.round(((r.voices + r.reporters) / totalVoices) * 100) / 100; });
  rows.sort((a, b) => (b.voices + b.reporters) - (a.voices + a.reporters) || a.industry.localeCompare(b.industry));
  rows.forEach((r, i) => { r.rank = i + 1; });
  return {
    window: windowKey, bucketHours: w.bucketHours,
    industries: rows,
    totals: {
      voices: rows.reduce((a, r) => a + r.voices, 0), reporters: rows.reduce((a, r) => a + r.reporters, 0),
      openCases: rows.reduce((a, r) => a + r.openCases, 0), unrouted: rows.reduce((a, r) => a + r.unrouted, 0),
    },
  };
}

const compactPulse = (p) => ({ totals: p.totals, peaks: p.peaks.map((k) => ({ bucket: k.bucket, voices: k.voices, baseline: k.baseline, z: k.z, drivers: k.drivers.map((d) => ({ topic: d.topic, voices: d.voices })) })) });

/** Level 2: everything for one industry. */
export async function industryIntelligence(industry, { window = '7d' } = {}) {
  if (!INDUSTRIES.includes(industry)) throw new Error(`Unknown industry ${industry}`);
  const w = WINDOWS[window] ?? WINDOWS['7d'];
  const hours = w.bucketHours * w.buckets;
  const orgs = await organisations(industry);
  const [vel, hot, demand, rec, sim, cross, route, gen, indPulse, platformPulse] = await Promise.all([
    velocity(industry, w), hotPlaces(industry, hours), one(DEMAND_SQL('AND category = $1'), [industry]),
    recurring(industry), similarCases(industry), crossIndustry(industry), routing(industry, orgs), general(window),
    pulse({ window: window === '30d' ? '30d' : window, scope: { industry } }), pulse({ window: window === '30d' ? '30d' : window }),
  ]);
  const me = gen.industries.find((r) => r.industry === industry);
  return {
    industry, window, generatedAt: new Date().toISOString(),
    algorithms: {
      velocity: vel,
      hotPlaces: hot,
      demandSupply: demandSupply(demand, orgs),
      recurring: rec,
      similarCases: sim,
      crossIndustry: cross.map((h) => ({ ...h, otherIndustries: Object.fromEntries(Object.entries(h.industries).filter(([k]) => k !== industry)) })),
      routing: route,
      organisations: orgs.map((o) => ({
        id: o.id, name: o.name, serviceArea: o.service_area, isDemo: o.is_demo,
        openCases: o.open_cases, casesTotal: o.cases_total, responseRate: o.response_rate, resolutionRate: o.resolution_rate,
        medianHoursToRespond: o.median_h == null ? null : Math.round(o.median_h * 10) / 10,
        load: Math.round((o.open_cases / config.industryOrgCapacity) * 100) / 100,
      })),
      pulse: compactPulse(indPulse),
    },
    general: { ...gen, thisIndustry: me, platformPulse: compactPulse(platformPulse) },
    methods: METHODS,
  };
}

/** Level 1: one row per industry + every cross-industry hotspot. */
export async function systemIntelligence({ window = '7d' } = {}) {
  const [gen, demand, orgs, rec, cross] = await Promise.all([
    general(window),
    many(`SELECT category AS industry, count(*)::int AS open_cases, COALESCE(sum(independent_reports), 0)::int AS affected,
      count(DISTINCT lower(place)) FILTER (WHERE place <> '')::int AS places,
      count(*) FILTER (WHERE entity_id IS NULL)::int AS unrouted,
      count(*) FILTER (WHERE severity IN ('HIGH','CRITICAL'))::int AS severe
      FROM cases WHERE ${OPEN} GROUP BY 1`),
    many(`SELECT e.industry, e.id, count(c.id) FILTER (WHERE c.status NOT IN ('CLOSED','RESOLVED'))::int AS open_cases
      FROM entities e LEFT JOIN cases c ON c.entity_id = e.id WHERE e.status = 'VERIFIED' GROUP BY e.industry, e.id`),
    many(`SELECT category AS industry, count(*)::int AS places FROM (
        SELECT category, lower(trim(place)) FROM cases
        WHERE place <> '' AND created_at >= now() - make_interval(days => $1::int)
        GROUP BY 1, 2 HAVING count(*) >= 2 OR count(*) FILTER (WHERE status = 'REOPENED') > 0) x GROUP BY 1`, [config.recurringWindowDays]),
    crossIndustry(null),
  ]);
  const empty = { open_cases: 0, affected: 0, places: 0, unrouted: 0, severe: 0 };
  return {
    scope: 'ALL', window, generatedAt: new Date().toISOString(),
    industries: gen.industries.map((g) => ({
      ...g,
      demandSupply: demandSupply(demand.find((d) => d.industry === g.industry) ?? empty, orgs.filter((o) => o.industry === g.industry)),
      recurringPlaces: rec.find((r) => r.industry === g.industry)?.places ?? 0,
    })),
    crossIndustry: cross,
    totals: gen.totals,
    methods: METHODS,
  };
}
