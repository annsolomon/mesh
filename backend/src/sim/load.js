// Full-scale simulation — a whole simulated city over `days` days, written through the real
// services, then measured: how long every algorithm takes on that volume and what it counted.
import { randomUUID } from 'node:crypto';
import { many, one, q, tx } from '../db/pool.js';
import { config } from '../config.js';
import { simulation } from '../realtime/bus.js';
import { createSignal } from '../routes/civic.js';
import { postEntityUpdate, recordFeedback, routeCase, transition } from '../services/cases.js';
import { pulse, responsiveness } from '../intelligence/pulse.js';
import { industryIntelligence, systemIntelligence } from '../intelligence/industry.js';
import { manifest, readPage, RESOURCES } from '../intelligence/sweep.js';
import { createApp, SUPREME_SCOPES } from '../services/agentApps.js';
import { CHATTER, DISTRICTS, ORG_NAMES, PLACES, RESPONSES, SCALES, TEMPLATES, fill, rng } from './catalog.js';
import { createOrganisation, createPeople, finishRun, insertLikes, insertPosts, insertRec, newRun, progress } from './engine.js';
import { INDUSTRIES } from '../intelligence/lens.js';

const HOUR = 3600e3;
const DAY = 24 * HOUR;
// Evening-heavy day: people post before work and after dinner.
const DIURNAL = [1, .6, .4, .3, .3, .5, 1.2, 2, 2.2, 1.8, 1.5, 1.4, 1.5, 1.4, 1.3, 1.4, 1.7, 2.1, 2.6, 2.9, 2.7, 2.2, 1.6, 1.2];
const TEMPLATE_WEIGHT = { INFRASTRUCTURE: 5, ENVIRONMENT: 4, TRANSPORT: 4, SAFETY: 2, HEALTH: 2.5, EDUCATION: 1, COMMERCE: 1, TOURISM: 1, GOVERNANCE: 1.5 };

function timeIn(rnd, fromMs, toMs) {
  // pick a day, then an hour by the diurnal curve
  for (;;) {
    const t = fromMs + rnd.next() * (toMs - fromMs);
    const h = new Date(t).getHours();
    if (rnd.next() * 3 < DIURNAL[h]) return t;
  }
}

/** Plans the lifecycle an incident will go through, based on its age and its organisation's load. */
function planPath(rnd, ageH, voices) {
  if (ageH < 6) return rnd.chance(0.6) ? 'none' : 'routed';
  const serious = voices >= 10;
  return rnd.weighted([
    ['none', serious ? 6 : 14], ['routed', 8], ['acknowledged', 14], ['in_progress', 12],
    ['resolved_confirmed', ageH > 48 ? 32 : 8], ['resolved_disputed', ageH > 48 ? 7 : 1], ['partly', ageH > 48 ? 7 : 1],
  ]);
}

export async function createLoadRun({ scale = 'city', days = 30, seed = 7 } = {}, admin) {
  const S = SCALES[scale];
  if (!S) throw new Error(`Unknown scale ${scale}. One of: ${Object.keys(SCALES).join(', ')}`);
  return newRun('LOAD', `${S.label} scale, ${days} days`, { scale, days, seed }, admin?.id);
}

export async function runLoad({ scale = 'city', days = 30, seed = 7 } = {}, admin, { onProgress = () => {}, run: given } = {}) {
  const S = SCALES[scale];
  if (!S) throw new Error(`Unknown scale ${scale}. One of: ${Object.keys(SCALES).join(', ')}`);
  const run = given ?? await createLoadRun({ scale, days, seed }, admin);
  const rnd = rng(seed);
  const now = Date.now();
  const start = now - days * DAY;
  const stats = { phase: 'people', scale, label: S.label, days, timings: {}, counts: {} };
  const phase = async (name, fn) => {
    stats.phase = name;
    onProgress({ ...stats });
    await progress(run.id, stats);
    const t = Date.now();
    const out = await fn();
    stats.timings[name] = Date.now() - t;
    return out;
  };

  try {
    await simulation.run({ silent: true, live: false, runId: run.id }, async () => {
      // ── people and organisations ────────────────────────────────
      const people = await phase('people', () => tx((db) => createPeople(db, run.id, S.users, rnd)));
      stats.counts.people = people.length;
      const orgs = await phase('organisations', () => tx(async (db) => {
        const out = [];
        let i = 0;
        const districts = Object.keys(DISTRICTS);
        for (const industry of INDUSTRIES) {
          for (const [k, name] of (ORG_NAMES[industry] ?? []).entries()) {
            const op = people[people.length - 1 - i++];
            const e = await createOrganisation(db, run.id, industry, `SIM ${name}`, districts[k % districts.length], op);
            out.push({ ...e, op_id: op.id });
          }
        }
        return out;
      }));
      stats.counts.organisations = orgs.length;

      // ── everyday chatter ────────────────────────────────────────
      const chatter = await phase('chatter', async () => {
        const rows = [];
        for (let i = 0; i < S.chatter; i++) {
          const place = rnd.pick(PLACES);
          rows.push({
            authorId: rnd.pick(people).id, content: fill(rnd.pick(CHATTER), { place: place.name }), place: place.name,
            ...rnd.jitterKm(place.lat, place.lng, 1), createdAt: new Date(timeIn(rnd, start, now)), viaMesh: rnd.chance(0.06), hops: rnd.int(1, 5),
          });
        }
        return tx((db) => insertPosts(db, run.id, rows));
      });
      stats.counts.chatterPosts = chatter.length;

      // ── incidents: reports → cases → lifecycle ─────────────────
      const weighted = TEMPLATES.map((t) => [t, TEMPLATE_WEIGHT[t.industry] ?? 1]);
      const plans = [];
      for (let i = 0; i < S.incidents; i++) {
        const recur = plans.length > 10 && rnd.chance(0.12) ? rnd.pick(plans) : null;
        const t = recur?.template ?? rnd.weighted(weighted);
        const place = recur?.place ?? rnd.pick(PLACES);
        plans.push({ template: t, place, t0: timeIn(rnd, start + 2 * HOUR, now - 10 * 60e3), voices: Math.max(1, rnd.pareto(1, S.maxVoices, 1.15)) });
      }
      // a surge in the last day: the same flood hits three places at once → peak detection
      const flood = TEMPLATES.find((t) => t.id === 'env-flood');
      for (const name of ['Velachery', 'Adyar', 'Mylapore']) {
        plans.push({ template: flood, place: PLACES.find((p) => p.name === name), t0: now - rnd.int(2, 5) * HOUR, voices: Math.round(S.maxVoices * 0.6), surge: true });
      }
      plans.sort((a, b) => a.t0 - b.t0);

      const load = new Map(orgs.map((o) => [o.id, 0]));
      let incidentPosts = 0; let reports = 0; let repeats = 0; let bystanderPosts = 0;
      const allPostIds = chatter.map((c) => c.id);
      await phase('incidents', async () => {
        for (const [idx, pl] of plans.entries()) {
          if (idx % 25 === 0) { stats.incidentProgress = `${idx}/${plans.length}`; onProgress({ ...stats }); await progress(run.id, stats); }
          const { template: t, place } = pl;
          const reporters = new Set();
          while (reporters.size < Math.min(pl.voices, people.length)) reporters.add(rnd.pick(people));
          const rep = [...reporters];
          const nBystanders = Math.floor(pl.voices * 0.6);
          const nRepeats = Math.floor(pl.voices * 0.15);
          const span = Math.min(pl.surge ? 2 * HOUR : 20 * HOUR, now - pl.t0 - 60e3);
          const postRows = [...rep, ...Array.from({ length: nBystanders }, () => rnd.pick(people))].map((u, i) => ({
            authorId: u.id, content: fill(t.posts[i % t.posts.length], { place: place.name }), place: place.name,
            ...rnd.jitterKm(place.lat, place.lng, 0.4), createdAt: new Date(pl.t0 + rnd.next() * span), viaMesh: rnd.chance(0.1), hops: rnd.int(1, 4),
          }));

          await tx(async (db) => {
            const inserted = await insertPosts(db, run.id, postRows);
            inserted.forEach((x) => allPostIds.push(x.id));
            incidentPosts += rep.length; bystanderPosts += nBystanders;
            const sigIds = [];
            let caseId = null;
            for (let i = 0; i < rep.length; i++) {
              const r = await createSignal(db, {
                id: randomUUID(), postId: inserted[i].id, category: t.industry, severity: t.severity, title: t.title,
                summary: inserted[i].content, place: place.name, lat: inserted[i].lat, lng: inserted[i].lng, visibility: 'PUBLIC',
              }, { userId: rep[i].id }, { isDemo: true });
              sigIds.push([r.signal.id, inserted[i].createdAt]);
              caseId = r.signal.case_id;
            }
            for (let i = 0; i < nRepeats; i++) {
              const r = await createSignal(db, {
                id: randomUUID(), category: t.industry, severity: t.severity, title: t.title, summary: 'Reporting again',
                place: place.name, ...rnd.jitterKm(place.lat, place.lng, 0.3), visibility: 'PUBLIC',
              }, { userId: rep[i % rep.length].id }, { isDemo: true });
              sigIds.push([r.signal.id, new Date(pl.t0 + span * (0.5 + rnd.next() / 2))]);
            }
            reports += rep.length + nRepeats; repeats += nRepeats;
            // put the reports back in time
            await db.q(`UPDATE signals s SET created_at = v.at, sim_run_id = $3 FROM unnest($1::uuid[], $2::timestamptz[]) AS v(id, at) WHERE s.id = v.id`,
              [sigIds.map((x) => x[0]), sigIds.map((x) => x[1]), run.id]);
            const c = await db.one(`SELECT * FROM cases WHERE id = $1`, [caseId]);
            const fresh = !c.sim_run_id && (await db.one(`SELECT 1 AS x FROM case_events WHERE case_id = $1 AND kind = 'CREATED' AND data->>'signalId' = ANY($2)`, [caseId, sigIds.map((x) => x[0])]));
            if (!fresh) return;   // joined an existing case: grouping did its job

            const ageH = (now - pl.t0) / HOUR;
            const path = planPath(rnd, ageH, c.independent_reports);
            const org = orgs.filter((o) => o.industry === t.industry).sort((a, b) => load.get(a.id) - load.get(b.id))[0];
            const events = [[pl.t0, null]];   // [time, last event id at that time]
            const mark = async (at) => events.push([Math.min(at, now - 60e3), (await db.one(`SELECT max(id) AS m FROM case_events WHERE case_id = $1`, [caseId])).m]);
            await mark(pl.t0 + span);
            const actorFor = (o) => ({ type: 'ENTITY', role: 'VERIFIED', userId: o.op_id, entityId: o.id, label: o.name });
            const adminActor = { type: 'ADMIN', role: 'ADMIN', userId: admin?.id ?? null, label: 'NEXA Admin' };
            let tRespond = null; let tResolve = null;
            if (path !== 'none' && org) {
              const busy = load.get(org.id);
              const tRoute = pl.t0 + span + (0.5 + rnd.next() * 6) * HOUR;
              await routeCase(db, caseId, org.id, adminActor, { note: 'simulated routing' });
              await mark(tRoute);
              load.set(org.id, busy + 1);
              if (path !== 'routed') {
                tRespond = tRoute + (1 + rnd.next() * (4 + busy * 0.8)) * HOUR;
                await postEntityUpdate(db, caseId, 'RESPONSE', fill(RESPONSES.ack, { org: org.name, voices: c.independent_reports, title: t.title, place: place.name }), actorFor(org));
                await mark(tRespond);
              }
              if (['in_progress', 'resolved_confirmed', 'resolved_disputed', 'partly'].includes(path)) {
                await transition(db, caseId, 'IN_PROGRESS', actorFor(org), { message: 'Field team on site' });
                await mark(tRespond + (2 + rnd.next() * 20) * HOUR);
              }
              if (['resolved_confirmed', 'resolved_disputed', 'partly'].includes(path)) {
                const tDone = tRespond + (24 + rnd.next() * 72) * HOUR;
                await postEntityUpdate(db, caseId, 'ACTION', fill(RESPONSES.action, { place: place.name, fix: RESPONSES.fixes[t.industry] }), actorFor(org));
                await transition(db, caseId, 'ACTION_TAKEN', actorFor(org), { message: 'Work completed' });
                await transition(db, caseId, path === 'partly' ? 'PARTIALLY_RESOLVED' : 'RESOLVED', actorFor(org), { message: 'Organisation reports: fixed' });
                load.set(org.id, load.get(org.id) - 1);
                tResolve = Math.min(tDone, now - 30 * 60e3);
                await mark(tResolve);
                const mix = path === 'resolved_confirmed' ? [['YES', 80], ['PARTIAL', 12], ['NO', 8]] : path === 'partly' ? [['YES', 30], ['PARTIAL', 50], ['NO', 20]] : [['YES', 10], ['PARTIAL', 10], ['NO', 80]];
                const voters = rep.slice(0, Math.max(1, Math.ceil(rep.length * 0.7)));
                let fb = null;
                for (const v of voters) fb = await recordFeedback(db, caseId, v.id, rnd.weighted(mix), '');
                await mark(tResolve + 6 * HOUR);
                if (fb?.reopen === 'SUGGESTED' && rnd.chance(0.6)) {
                  await db.q(`UPDATE recommendations SET status = 'APPROVED', decided_at = now(), decision_note = 'simulated approval' WHERE case_id = $1 AND kind = 'REOPEN' AND status = 'PENDING'`, [caseId]);
                  await transition(db, caseId, 'REOPENED', adminActor, { message: 'Reopened: the community says it is not fixed' });
                  await mark(tResolve + 10 * HOUR);
                  tResolve = null;
                }
              }
            }
            // spread the timeline over the planned times
            let prev = (await db.one(`SELECT min(id) - 1 AS m FROM case_events WHERE case_id = $1`, [caseId])).m;
            for (const [at, maxId] of events.slice(1)) {
              if (maxId == null || maxId <= prev) continue;
              await db.q(`UPDATE case_events SET created_at = to_timestamp($3 / 1000.0) + (id - $1) * interval '10 milliseconds' WHERE case_id = $4 AND id > $1 AND id <= $2`, [prev, maxId, at, caseId]);
              prev = maxId;
            }
            await db.q(`UPDATE case_events SET created_at = to_timestamp($2 / 1000.0) WHERE case_id = $1 AND kind = 'CREATED'`, [caseId, pl.t0]);
            await db.q(`UPDATE cases SET sim_run_id = $2, created_at = to_timestamp($3 / 1000.0),
                first_response_at = CASE WHEN first_response_at IS NULL THEN NULL ELSE to_timestamp($4 / 1000.0) END,
                resolved_at = CASE WHEN resolved_at IS NULL THEN NULL ELSE to_timestamp($5 / 1000.0) END,
                updated_at = (SELECT max(created_at) FROM case_events WHERE case_id = $1)
              WHERE id = $1`, [caseId, run.id, pl.t0, tRespond ?? pl.t0, tResolve ?? now]);
            await db.q(`UPDATE feedback SET created_at = to_timestamp($2 / 1000.0) WHERE case_id = $1`, [caseId, (tResolve ?? now - HOUR) + 3 * HOUR > now ? now - 60e3 : (tResolve ?? now - HOUR) + 3 * HOUR]);
          });
        }
      });
      Object.assign(stats.counts, { incidentsPlanned: plans.length, reporterPosts: incidentPosts, bystanderPosts, reportsFiled: reports, repeatReports: repeats });

      // ── engagement: likes and follows (never counted as voices) ──
      await phase('engagement', async () => {
        const pairs = [];
        for (let i = 0; i < S.likes; i++) pairs.push([rnd.pick(people).id, rnd.pick(allPostIds)]);
        stats.counts.likes = await tx((db) => insertLikes(db, pairs));
        const f = [];
        for (let i = 0; i < people.length * 4; i++) { const a = rnd.pick(people).id; const b = rnd.pick(people).id; if (a !== b) f.push([a, b]); }
        const r = await q(`INSERT INTO follows (follower_id, followee_id) SELECT * FROM unnest($1::uuid[], $2::uuid[]) ON CONFLICT DO NOTHING`, [f.map((x) => x[0]), f.map((x) => x[1])]);
        stats.counts.follows = r.rowCount;
      });

      // ── Level 2 engines fill the approval queue for unrouted cases ──
      await phase('ai-proposals', async () => {
        let n = 0;
        for (const industry of INDUSTRIES) {
          const x = await industryIntelligence(industry, { window: '30d' });
          await tx(async (db) => {
            for (const r of x.algorithms.routing.slice(0, 8)) {
              const best = r.candidates[0];
              if (!best) continue;
              const pending = await db.one(`SELECT 1 AS x FROM recommendations WHERE case_id = $1 AND kind = 'ROUTE' AND status = 'PENDING'`, [r.case.id]);
              if (pending) continue;
              await insertRec(db, r.case.id, 'INDUSTRY', 'ROUTE', `Route "${r.case.title}" to ${best.name}`, best.why.join('; '), { entityId: best.entityId }, [{ type: 'candidates', list: r.candidates }]);
              n++;
            }
          });
        }
        stats.counts.aiProposals = n;
      });
    });

    // ── measure: how the algorithms cope with this volume ──────────
    const bench = {};
    const time = async (name, fn) => { const t = Date.now(); const out = await fn(); bench[name] = Date.now() - t; return out; };
    await phase('benchmark', async () => {
      const p7 = await time('pulse 7d', () => pulse({ window: '7d' }));
      const p30 = await time('pulse 30d', () => pulse({ window: '30d' }));
      await time('responsiveness', () => responsiveness());
      const sys = await time('system intelligence (all industries)', () => systemIntelligence({ window: '30d' }));
      const per = [];
      for (const i of INDUSTRIES) { const t = Date.now(); await industryIntelligence(i, { window: '30d' }); per.push(Date.now() - t); }
      bench['industry intelligence (avg of 9)'] = Math.round(per.reduce((a, b) => a + b, 0) / per.length);
      bench['industry intelligence (slowest)'] = Math.max(...per);
      // one complete Supreme sweep with a temporary app
      const app = await tx((db) => createApp(db, { kind: 'SUPREME', ownerId: admin.id, name: `SIM sweep benchmark ${run.id.slice(0, 8)}`, scopes: SUPREME_SCOPES, requestId: `sim:${run.id}` }));
      let rows = 0;
      const t = Date.now();
      for (const resource of Object.keys(RESOURCES)) {
        let cursor = '';
        for (;;) {
          const page = await readPage(app.app.id, resource, { cursor, limit: 500 });
          rows += page.data.length;
          if (page.done) break;
          cursor = page.nextCursor;
        }
      }
      bench['supreme full sweep'] = Date.now() - t;
      const m = await manifest(app.app.id);
      await q(`UPDATE agent_apps SET status = 'REVOKED' WHERE id = $1`, [app.app.id]);
      stats.sweep = { rows, rowsPerSecond: Math.round(rows / Math.max(1, (Date.now() - t) / 1000)), coverage: m.coverage, everyResourceSwept: m.everyResourceSwept };
      stats.pulse = { voices7d: p7.totals.voices, peaks7d: p7.peaks.length, voices30d: p30.totals.voices, peaks30d: p30.peaks.length, latestPeak: p7.peaks.at(-1) ?? null };
      stats.industries = sys.industries.map((r) => ({ industry: r.industry, trend: r.trend, voices: r.voices, openCases: r.openCases, gap: r.demandSupply.gapScore, gapLabel: r.demandSupply.label, organisations: r.demandSupply.organisations, recurringPlaces: r.recurringPlaces }));
      stats.crossIndustryHotspots = sys.crossIndustry.length;
    });
    stats.benchmark = bench;

    // ── count every bit ─────────────────────────────────────────────
    const c = await one(`SELECT
      (SELECT count(*) FROM posts WHERE sim_run_id = $1)::int AS posts,
      (SELECT count(DISTINCT author_id) FROM posts WHERE sim_run_id = $1)::int AS distinct_authors,
      (SELECT count(*) FROM posts WHERE sim_run_id = $1 AND signal_suggested)::int AS lens_flagged,
      (SELECT count(*) FROM posts WHERE sim_run_id = $1 AND via_mesh)::int AS via_mesh,
      (SELECT count(*) FROM signals WHERE sim_run_id = $1)::int AS reports,
      (SELECT count(*) FROM cases WHERE sim_run_id = $1)::int AS cases,
      (SELECT COALESCE(sum(independent_reports), 0) FROM cases WHERE sim_run_id = $1)::int AS independent_voices,
      (SELECT count(*) FROM cases WHERE sim_run_id = $1 AND entity_id IS NOT NULL)::int AS routed,
      (SELECT count(*) FROM cases WHERE sim_run_id = $1 AND first_response_at IS NOT NULL)::int AS responded,
      (SELECT count(*) FROM cases WHERE sim_run_id = $1 AND status IN ('RESOLVED','CLOSED'))::int AS resolved,
      (SELECT count(*) FROM cases WHERE sim_run_id = $1 AND status = 'REOPENED')::int AS reopened,
      (SELECT count(*) FROM cases WHERE sim_run_id = $1 AND first_response_at IS NULL AND status NOT IN ('CLOSED','RESOLVED') AND created_at < now() - make_interval(hours => $2))::int AS unheard,
      (SELECT count(*) FROM case_events e JOIN cases x ON x.id = e.case_id WHERE x.sim_run_id = $1)::int AS timeline_entries,
      (SELECT count(*) FROM feedback f JOIN cases x ON x.id = f.case_id WHERE x.sim_run_id = $1)::int AS feedback,
      (SELECT count(*) FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.sim_run_id = $1)::int AS notifications,
      (SELECT count(*) FROM recommendations r JOIN cases x ON x.id = r.case_id WHERE x.sim_run_id = $1 AND r.status = 'PENDING')::int AS pending_recommendations`,
    [run.id, config.unheardAfterHours]);
    stats.ledger = [
      ['Simulated people', stats.counts.people, 'accounts that exist'],
      ['People who posted', c.distinct_authors, 'distinct authors'],
      ['Posts', c.posts, `${stats.counts.chatterPosts} everyday, ${stats.counts.reporterPosts} reporting, ${stats.counts.bystanderPosts} talking about problems`],
      ['Arrived over the mesh', c.via_mesh, 'uploaded by another phone'],
      ['Lens flagged as a problem', c.lens_flagged, 'suggested to the author as a report'],
      ['Reports filed', c.reports, `${stats.counts.repeatReports} were repeat reports by the same person`],
      ['Incidents planned', stats.counts.incidentsPlanned, 'what the generator intended'],
      ['Cases formed', c.cases, 'reports grouped by industry, 3 km and 72 h — repeats of a place join an open case'],
      ['Independent voices on cases', c.independent_voices, 'each person counted once per case'],
      ['Likes (not counted)', stats.counts.likes, 'never used as evidence'],
      ['Routed', c.routed, pct(c.routed, c.cases)],
      ['Got an official response', c.responded, pct(c.responded, c.cases)],
      ['Resolved', c.resolved, pct(c.resolved, c.cases)],
      ['Reopened by the community', c.reopened, 'organisation said fixed, most reporters said no'],
      ['Unheard (no response after 24 h)', c.unheard, 'the list Supreme escalates'],
      ['Timeline entries', c.timeline_entries, 'public + internal'],
      ['Community verdicts', c.feedback, 'did it get better?'],
      ['Notifications sent', c.notifications, 'to reporters'],
      ['AI proposals waiting for people', c.pending_recommendations, 'level 2 routing proposals + reopen proposals'],
    ];
    stats.totals = c;
    stats.phase = 'done';
    await finishRun(run.id, { stats });
    onProgress({ ...stats });
    return { runId: run.id, stats };
  } catch (e) {
    stats.phase = 'failed';
    await finishRun(run.id, { stats, error: e.message });
    throw e;
  }
}

const pct = (a, b) => `${b ? Math.round((a / b) * 100) : 0}% of cases`;

/** Removes every simulated row. The audit log is append-only and keeps its entries. */
export async function clearSimulation() {
  return tx(async (db) => {
    const touched = await db.many(`SELECT DISTINCT case_id FROM signals WHERE sim_run_id IS NOT NULL AND case_id IS NOT NULL`);
    const counts = await db.one(`SELECT
      (SELECT count(*) FROM users WHERE sim_run_id IS NOT NULL)::int AS people,
      (SELECT count(*) FROM posts WHERE sim_run_id IS NOT NULL)::int AS posts,
      (SELECT count(*) FROM signals WHERE sim_run_id IS NOT NULL)::int AS reports,
      (SELECT count(*) FROM cases WHERE sim_run_id IS NOT NULL)::int AS cases,
      (SELECT count(*) FROM entities WHERE sim_run_id IS NOT NULL)::int AS organisations,
      (SELECT count(*) FROM sim_runs)::int AS runs`);
    await db.q(`DELETE FROM cases WHERE sim_run_id IS NOT NULL`);
    await db.q(`DELETE FROM signals WHERE sim_run_id IS NOT NULL`);
    await db.q(`DELETE FROM posts WHERE sim_run_id IS NOT NULL
      OR author_id IN (SELECT id FROM users WHERE sim_run_id IS NOT NULL)
      OR entity_id IN (SELECT id FROM entities WHERE sim_run_id IS NOT NULL)`);
    await db.q(`DELETE FROM agent_apps WHERE name LIKE 'SIM sweep benchmark%'`);
    await db.q(`UPDATE users SET entity_id = NULL WHERE sim_run_id IS NOT NULL`);
    await db.q(`DELETE FROM entities WHERE sim_run_id IS NOT NULL`);
    await db.q(`DELETE FROM users WHERE sim_run_id IS NOT NULL`);
    // real cases that simulated reports had joined: recount their voices
    await db.q(`UPDATE cases c SET independent_reports = (SELECT count(DISTINCT COALESCE(reporter_id::text, reporter_device_id)) FROM signals WHERE case_id = c.id)
      WHERE id = ANY($1)`, [touched.map((t) => t.case_id)]);
    await db.q(`DELETE FROM sim_runs`);
    return counts;
  });
}

export const listRuns = () => many(`SELECT id, kind, label, params, status, error, created_at, finished_at,
  stats->'phase' AS phase, stats->'incidentProgress' AS progress, stats->'case' AS "case", stats->'totalMs' AS total_ms
  FROM sim_runs ORDER BY created_at DESC LIMIT 30`);
export const getRun = (id) => one(`SELECT * FROM sim_runs WHERE id = $1`, [id]);
