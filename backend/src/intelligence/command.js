// Command center — one query set for the admin landing view.
import { many, one } from '../db/pool.js';
import { config } from '../config.js';
import { INDUSTRIES } from './lens.js';
import { pulse, responsiveness } from './pulse.js';

export async function commandCenter() {
  const [kpi, funnel, matrix, map, levels, sweep, p, r, runs] = await Promise.all([
    one(`SELECT
      (SELECT count(DISTINCT COALESCE(author_id::text, author_device_id)) FROM posts WHERE deleted_at IS NULL AND created_at > now() - interval '24 hours')::int AS voices_24h,
      (SELECT count(*) FROM posts WHERE created_at > now() - interval '24 hours')::int AS posts_24h,
      (SELECT count(*) FROM posts WHERE via_mesh AND created_at > now() - interval '24 hours')::int AS mesh_24h,
      (SELECT count(*) FROM signals WHERE created_at > now() - interval '24 hours')::int AS reports_24h,
      (SELECT count(*) FROM cases WHERE status NOT IN ('CLOSED','RESOLVED'))::int AS open_cases,
      (SELECT count(*) FROM cases WHERE status NOT IN ('CLOSED','RESOLVED') AND entity_id IS NULL)::int AS unrouted,
      (SELECT count(*) FROM cases WHERE first_response_at IS NULL AND status NOT IN ('CLOSED','RESOLVED') AND created_at < now() - make_interval(hours => $1))::int AS unheard,
      (SELECT count(*) FROM recommendations WHERE status = 'PENDING')::int AS pending,
      (SELECT count(*) FROM users)::int AS people,
      (SELECT count(*) FROM entities WHERE status = 'VERIFIED')::int AS organisations`, [config.unheardAfterHours]),
    one(`WITH c AS (SELECT c.*, (SELECT count(*) FILTER (WHERE verdict = 'YES') > count(*) FILTER (WHERE verdict = 'NO') AND count(*) > 0
            FROM feedback f WHERE f.case_id = c.id) AS confirmed FROM cases c WHERE c.created_at > now() - interval '30 days')
      SELECT count(*)::int AS reported,
        count(*) FILTER (WHERE entity_id IS NOT NULL)::int AS routed,
        count(*) FILTER (WHERE first_response_at IS NOT NULL)::int AS responded,
        count(*) FILTER (WHERE status IN ('ACTION_TAKEN','MONITORING','RESOLVED','PARTIALLY_RESOLVED','UNRESOLVED','CLOSED') OR resolved_at IS NOT NULL)::int AS acted,
        count(*) FILTER (WHERE status IN ('RESOLVED','CLOSED'))::int AS resolved,
        count(*) FILTER (WHERE status IN ('RESOLVED','CLOSED') AND confirmed)::int AS confirmed,
        count(*) FILTER (WHERE status = 'REOPENED')::int AS reopened
      FROM c`),
    many(`WITH days AS (SELECT generate_series(date_trunc('day', now()) - interval '13 days', date_trunc('day', now()), interval '1 day') AS d),
      v AS (
        SELECT topic AS industry, date_trunc('day', created_at) AS d, COALESCE(author_id::text, author_device_id) AS who FROM posts
          WHERE deleted_at IS NULL AND visibility = 'PUBLIC' AND topic = ANY($1) AND created_at >= now() - interval '14 days'
        UNION ALL
        SELECT category, date_trunc('day', created_at), COALESCE(reporter_id::text, reporter_device_id, id::text) FROM signals
          WHERE created_at >= now() - interval '14 days')
      SELECT i.industry, days.d AS day, count(DISTINCT v.who)::int AS voices
      FROM unnest($1::text[]) AS i(industry) CROSS JOIN days LEFT JOIN v ON v.industry = i.industry AND v.d = days.d
      GROUP BY 1, 2 ORDER BY 1, 2`, [INDUSTRIES]),
    many(`SELECT id, case_no, title, category, severity, status, lat, lng, place, independent_reports, entity_id IS NOT NULL AS routed,
        first_response_at IS NOT NULL AS responded
      FROM cases WHERE status NOT IN ('CLOSED','RESOLVED') AND lat IS NOT NULL ORDER BY independent_reports DESC LIMIT 600`),
    many(`SELECT kind, industry, status, webhook_url IS NOT NULL AS listening, last_seen_at, name FROM agent_apps WHERE status <> 'REVOKED'`),
    one(`SELECT max(completed_at) AS last_complete, sum(records)::int AS rows_read FROM agent_sweep_state`),
    pulse({ window: '7d' }),
    responsiveness(),
    many(`SELECT id, kind, label, status, created_at, stats->'phase' AS phase FROM sim_runs ORDER BY created_at DESC LIMIT 5`),
  ]);
  const byIndustry = INDUSTRIES.map((i) => {
    const rows = matrix.filter((m) => m.industry === i);
    return { industry: i, days: rows.map((x) => ({ day: x.day, voices: x.voices })), total: rows.reduce((a, x) => a + x.voices, 0) };
  }).sort((a, b) => b.total - a.total);
  const coverage = INDUSTRIES.map((i) => ({
    industry: i,
    industryAi: levels.some((l) => l.kind === 'INDUSTRY' && l.industry === i && l.status === 'ACTIVE' && l.listening),
  }));
  return {
    kpi, funnel, matrix: byIndustry, map, sweep,
    levels: {
      supreme: levels.filter((l) => l.kind === 'SUPREME' && l.status === 'ACTIVE').length,
      industry: levels.filter((l) => l.kind === 'INDUSTRY' && l.status === 'ACTIVE').length,
      organisation: levels.filter((l) => l.kind === 'AGENT' && l.status === 'ACTIVE').length,
      coverage,
    },
    pulse: { series: p.series, peaks: p.peaks, totals: p.totals, bucket: p.bucket },
    responsiveness: { responseRate: r.responseRate, resolutionRate: r.resolutionRate, reopenRate: r.reopenRate, medianHoursToRespond: r.medianHoursToRespond, medianHoursToResolve: r.medianHoursToResolve, unheard: r.unheard.slice(0, 6) },
    simulations: runs,
    simulatorEnabled: config.simulator,
    generatedAt: new Date().toISOString(),
  };
}
