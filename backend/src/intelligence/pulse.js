// Opinion Pulse — "every voice counts once".
// Volume is measured in distinct voices (authors/devices), never likes or reach,
// so a post with 2 likes about a broken bridge weighs the same as a viral one.
import { many, one } from '../db/pool.js';
import { detectPeaks, momentum, median } from './peaks.js';

const WINDOWS = { '24h': { hours: 24, bucket: 'hour' }, '7d': { hours: 168, bucket: 'hour' }, '30d': { hours: 720, bucket: 'day' } };

/** scope: { industry?: string, entityId?: uuid } — verified panels are scoped, admin/supreme is not. */
export async function pulse({ window = '7d', topic, scope = {} } = {}) {
  const w = WINDOWS[window] ?? WINDOWS['7d'];
  const topicFilter = scope.industry || topic || null;
  const params = [w.hours, w.bucket, topicFilter];

  const series = await many(`
    WITH buckets AS (
      SELECT generate_series(date_trunc($2::text, now() - make_interval(hours => $1::int)), date_trunc($2::text, now()), ('1 ' || $2::text)::interval) AS b
    ), p AS (
      SELECT date_trunc($2::text, created_at) AS b, COALESCE(author_id::text, author_device_id) AS voice, sentiment, signal_suggested
      FROM posts
      WHERE deleted_at IS NULL AND visibility = 'PUBLIC' AND reply_to IS NULL AND repost_of IS NULL
        AND created_at >= now() - make_interval(hours => $1::int)
        AND ($3::text IS NULL OR topic = $3)
    ), s AS (
      SELECT date_trunc($2::text, created_at) AS b, count(*) AS n FROM signals
      WHERE created_at >= now() - make_interval(hours => $1::int) AND ($3::text IS NULL OR category = $3)
      GROUP BY 1
    )
    SELECT buckets.b AS bucket,
           count(DISTINCT p.voice)::int AS voices,
           count(p.voice)::int AS posts,
           COALESCE(round(avg(p.sentiment)::numeric, 2), 0)::float AS sentiment,
           COALESCE(max(s.n), 0)::int AS signals
    FROM buckets LEFT JOIN p ON p.b = buckets.b LEFT JOIN s ON s.b = buckets.b
    GROUP BY buckets.b ORDER BY buckets.b`, params);

  const flags = detectPeaks(series.map((r) => r.voices), { window: w.bucket === 'hour' ? 12 : 7 });
  const peakRows = series.map((r, i) => ({ ...r, ...flags[i] })).filter((r) => r.peak);

  // what were people talking about during each peak?
  const peaks = [];
  for (const pk of peakRows.slice(-5)) {
    const drivers = await many(`
      SELECT topic, count(DISTINCT COALESCE(author_id::text, author_device_id))::int AS voices,
             mode() WITHIN GROUP (ORDER BY place) FILTER (WHERE place IS NOT NULL AND place <> '') AS place
      FROM posts WHERE deleted_at IS NULL AND visibility='PUBLIC' AND date_trunc($2::text, created_at) = $1::timestamptz
        AND ($3::text IS NULL OR topic = $3)
      GROUP BY topic ORDER BY voices DESC LIMIT 3`, [pk.bucket, w.bucket, topicFilter]);
    peaks.push({ bucket: pk.bucket, voices: pk.voices, baseline: pk.baseline, z: pk.z, drivers });
  }

  const topics = await many(`
    SELECT topic,
      count(DISTINCT COALESCE(author_id::text, author_device_id)) FILTER (WHERE created_at >= now() - make_interval(hours => $1::int))::int AS voices,
      count(DISTINCT COALESCE(author_id::text, author_device_id)) FILTER (WHERE created_at < now() - make_interval(hours => $1::int))::int AS prev_voices,
      COALESCE(round(avg(sentiment) FILTER (WHERE created_at >= now() - make_interval(hours => $1::int))::numeric, 2), 0)::float AS sentiment,
      count(*) FILTER (WHERE signal_suggested AND created_at >= now() - make_interval(hours => $1::int))::int AS issue_posts
    FROM posts
    WHERE deleted_at IS NULL AND visibility='PUBLIC' AND reply_to IS NULL
      AND created_at >= now() - make_interval(hours => $1::int * 2)
      AND ($2::text IS NULL OR topic = $2)
    GROUP BY topic ORDER BY voices DESC`, [w.hours, topicFilter]);
  const totalVoices = topics.reduce((a, t) => a + t.voices, 0) || 1;

  const places = await many(`
    SELECT place, count(DISTINCT COALESCE(author_id::text, author_device_id))::int AS voices,
           count(*) FILTER (WHERE signal_suggested)::int AS issue_posts
    FROM posts WHERE deleted_at IS NULL AND visibility='PUBLIC' AND place IS NOT NULL AND place <> ''
      AND created_at >= now() - make_interval(hours => $1::int) AND ($2::text IS NULL OR topic = $2)
    GROUP BY place ORDER BY voices DESC LIMIT 8`, [w.hours, topicFilter]);

  const totals = await one(`
    SELECT count(DISTINCT COALESCE(author_id::text, author_device_id))::int AS voices,
           count(*)::int AS posts,
           count(*) FILTER (WHERE via_mesh)::int AS mesh_posts,
           count(*) FILTER (WHERE signal_suggested)::int AS issue_posts
    FROM posts WHERE deleted_at IS NULL AND visibility='PUBLIC'
      AND created_at >= now() - make_interval(hours => $1::int) AND ($2::text IS NULL OR topic = $2)`, [w.hours, topicFilter]);

  return {
    window, bucket: w.bucket, scope: topicFilter ?? 'ALL',
    totals: { ...totals, meshShare: totals.posts ? Math.round((totals.mesh_posts / totals.posts) * 100) / 100 : 0 },
    series: series.map((r, i) => ({ ...r, z: flags[i].z, peak: flags[i].peak })),
    peaks,
    topics: topics.filter((t) => t.voices > 0).map((t) => ({
      topic: t.topic, voices: t.voices, shareOfVoice: Math.round((t.voices / totalVoices) * 100) / 100,
      momentum: momentum(t.voices, t.prev_voices), sentiment: t.sentiment, issuePosts: t.issue_posts,
    })),
    places,
    method: 'Distinct voices per bucket; peak = z-score >= 2.5 vs trailing baseline and >= 3 voices. Engagement is not counted.',
  };
}

/** Accountability: did the system actually listen? */
export async function responsiveness({ scope = {} } = {}) {
  const p = [scope.entityId ?? null, scope.industry ?? null];
  const where = `($1::uuid IS NULL OR entity_id = $1) AND ($2::text IS NULL OR category = $2)`;
  const agg = await one(`
    SELECT count(*)::int AS cases,
      count(*) FILTER (WHERE first_response_at IS NOT NULL)::int AS responded,
      count(*) FILTER (WHERE status IN ('RESOLVED','CLOSED'))::int AS resolved,
      count(*) FILTER (WHERE status = 'PARTIALLY_RESOLVED')::int AS partially,
      count(*) FILTER (WHERE status = 'REOPENED')::int AS reopened,
      COALESCE(sum(independent_reports), 0)::int AS voices_in_cases
    FROM cases WHERE ${where}`, p);
  const ack = await many(`SELECT extract(epoch FROM first_response_at - created_at) / 3600 AS h FROM cases
    WHERE first_response_at IS NOT NULL AND ${where} ORDER BY created_at DESC LIMIT 500`, p);
  const res = await many(`SELECT extract(epoch FROM resolved_at - created_at) / 3600 AS h FROM cases
    WHERE resolved_at IS NOT NULL AND ${where} ORDER BY created_at DESC LIMIT 500`, p);
  const unheard = await many(`
    SELECT id, case_no, title, category, severity, independent_reports, place, created_at
    FROM cases WHERE first_response_at IS NULL AND status NOT IN ('CLOSED','RESOLVED')
      AND created_at < now() - make_interval(hours => $3) AND ${where}
    ORDER BY independent_reports DESC, created_at ASC LIMIT 10`, [...p, Number(process.env.UNHEARD_AFTER_HOURS || 24)]);
  const feedback = await one(`
    SELECT count(*) FILTER (WHERE verdict='YES')::int AS yes, count(*) FILTER (WHERE verdict='PARTIAL')::int AS partial,
           count(*) FILTER (WHERE verdict='NO')::int AS no, count(*)::int AS total
    FROM feedback f JOIN cases c ON c.id = f.case_id WHERE ($1::uuid IS NULL OR c.entity_id = $1) AND ($2::text IS NULL OR c.category = $2)`, p);
  const rate = (a, b) => (b ? Math.round((a / b) * 100) / 100 : 0);
  const round1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
  return {
    ...agg,
    responseRate: rate(agg.responded, agg.cases),
    resolutionRate: rate(agg.resolved, agg.cases),
    reopenRate: rate(agg.reopened, agg.cases),
    medianHoursToRespond: round1(median(ack.map((r) => Number(r.h)))),
    medianHoursToResolve: round1(median(res.map((r) => Number(r.h)))),
    communityFeedback: feedback,
    unheard,
    note: 'Unheard = no official response after the configured window. These are system metrics, not a ranking of organisations.',
  };
}
