// Scenario simulator — one problem, followed through every step, with every count recorded.
//
// citizens post → Lens classifies → people report → counting (voices, duplicates, likes)
// → grouping into a case → L2 Industry reads the industry and proposes a route → a person approves
// → L3 Organisation drafts a response → a person approves → work → outcome → community feedback
// → (reopen if the community says it isn't fixed) → L1 Supreme reviews against the whole system.
//
// Everything runs through the real services and the real algorithms. Nothing is sent to
// connected AI (the simulation context is silent); built-in engines play each level.
import { randomUUID } from 'node:crypto';
import { many, one, q, tx } from '../db/pool.js';
import { analyze, INDUSTRIES } from '../intelligence/lens.js';
import { pulse } from '../intelligence/pulse.js';
import { simulation } from '../realtime/bus.js';
import { createSignal } from '../routes/civic.js';
import { config } from '../config.js';
import { haversineKm } from '../intelligence/peaks.js';
import { postEntityUpdate, recordFeedback, routeCase, transition } from '../services/cases.js';
import { decide } from '../services/recommendations.js';
import { PLACES, RESPONSES, TEMPLATES, fill, rng, templateById } from './catalog.js';
import {
  createPeople, ensureOrganisation, finishRun, industryEngine, insertLikes, insertPosts, newRun,
  organisationEngine, placeByName, supremeEngine,
} from './engine.js';

export const OUTCOMES = ['fixed', 'partly', 'not_fixed', 'open'];
const VERDICT_MIX = {
  fixed: [['YES', 85], ['PARTIAL', 10], ['NO', 5]],
  partly: [['YES', 30], ['PARTIAL', 50], ['NO', 20]],
  not_fixed: [['YES', 8], ['PARTIAL', 12], ['NO', 80]],
};
// not_fixed: the organisation reports it fixed, the people who reported it disagree — the accountability test.
const OUTCOME_STATUS = { fixed: 'RESOLVED', partly: 'PARTIALLY_RESOLVED', not_fixed: 'RESOLVED' };

export function normalise(input = {}) {
  const t = input.templateId ? templateById(input.templateId) : null;
  const text = String(input.text ?? '').trim();
  const lens = text ? analyze(text) : null;
  const industry = input.industry ?? t?.industry ?? (lens && INDUSTRIES.includes(lens.topic) ? lens.topic : null);
  if (!industry || !INDUSTRIES.includes(industry)) throw new Error('Pick a problem, or describe one clearly enough to belong to an industry');
  const place = placeByName(input.place) ?? PLACES[0];
  const clamp = (v, lo, hi, d) => Math.max(lo, Math.min(hi, Number.isFinite(Number(v)) ? Math.round(Number(v)) : d));
  return {
    templateId: t?.id ?? null,
    industry,
    title: String(input.title ?? t?.title ?? lens?.suggestedTitle ?? 'Reported problem').slice(0, 120),
    posts: t ? t.posts : [text],
    severity: input.severity ?? t?.severity ?? lens?.severity ?? 'MODERATE',
    place,
    reporters: clamp(input.reporters, 1, 500, 25),
    repeats: clamp(input.repeats, 0, 500, 5),
    bystanders: clamp(input.bystanders, 0, 500, 10),
    likes: clamp(input.likes, 0, 5000, 60),
    spreadMinutes: clamp(input.spreadMinutes, 1, 1440, 90),
    outcome: OUTCOMES.includes(input.outcome) ? input.outcome : 'fixed',
    autoApprove: input.autoApprove !== false,
    ensureOrganisation: input.ensureOrganisation !== false,
    joinExisting: input.joinExisting === true,
    // hand the problem to a real account and stop there, so a person can work it in the Industry portal
    assignTo: input.assignTo ?? null,
    handOff: input.handOff === true,
    seed: clamp(input.seed, 1, 1e9, Date.now() % 1e9),
  };
}

export async function runScenario(input, admin) {
  const p = normalise(input);
  const run = await newRun('SCENARIO', p.title, p, admin.id);
  const rnd = rng(p.seed);
  const trace = [];
  const t0 = Date.now();
  const step = async (key, lane, title, fn) => {
    const s = Date.now();
    const out = (await fn()) ?? {};
    trace.push({ key, lane, title, ms: Date.now() - s, at: Date.now() - t0, ...out });
    return out;
  };
  const ctx = {};

  try {
    await simulation.run({ silent: true, live: false, runId: run.id }, async () => {
      // ── where it happens: a fresh spot unless asked to join an open case ──
      ctx.spot = { lat: p.place.lat, lng: p.place.lng };
      if (!p.joinExisting) {
        const open = await many(`SELECT case_no, lat, lng FROM cases WHERE category = $1 AND status NOT IN ('CLOSED','RESOLVED')
          AND updated_at >= now() - make_interval(hours => $2) AND lat IS NOT NULL`, [p.industry, config.clusterWindowHours]);
        const clear = (pt) => open.every((c) => haversineKm(pt, c) > config.clusterRadiusKm + 0.6);
        let found = clear(ctx.spot) ? ctx.spot : null;
        for (let ring = 1; !found && ring <= 6; ring++) {
          for (let k = 0; k < 8 && !found; k++) {
            const ang = (k / 8) * 2 * Math.PI;
            const pt = { lat: p.place.lat + Math.sin(ang) * ring * 4 / 111, lng: p.place.lng + Math.cos(ang) * ring * 4 / 111 };
            if (clear(pt)) found = pt;
          }
        }
        if (found && found !== ctx.spot) {
          trace.push({ key: 'spot', lane: 'count', title: 'A fresh spot', at: 0, ms: 0,
            text: `An open ${p.industry.toLowerCase()} case already sits at ${p.place.name}. This rehearsal happens ${Math.round(haversineKm(found, ctx.spot))} km away so it starts its own case (turn on "join an open case" to add to it instead).` });
        }
        ctx.spot = found ?? ctx.spot;
      }

      // ── citizens and what they write ──────────────────────────────
      await step('people', 'citizens', 'Citizens appear', async () => {
        ctx.people = await tx((db) => createPeople(db, run.id, p.reporters + p.bystanders, rnd));
        ctx.reporters = ctx.people.slice(0, p.reporters);
        ctx.bystanders = ctx.people.slice(p.reporters);
        return { counts: { reporters: p.reporters, bystanders: p.bystanders, total: ctx.people.length },
          text: `${p.reporters} people will report the problem at ${p.place.name}; ${p.bystanders} more will only talk about it.` };
      });

      await step('posts', 'citizens', 'They post about it', async () => {
        const now = Date.now();
        const rows = ctx.people.map((u, i) => {
          const at = p.place;
          const spot = rnd.jitterKm(ctx.spot.lat, ctx.spot.lng, 0.3);
          return {
            authorId: u.id, content: fill(p.posts[i % p.posts.length], { place: at.name }), place: at.name, ...spot,
            createdAt: new Date(now - rnd.next() * p.spreadMinutes * 60e3), viaMesh: rnd.chance(0.12), hops: rnd.int(1, 4),
          };
        });
        ctx.posts = await tx((db) => insertPosts(db, run.id, rows));
        const byTopic = {};
        for (const x of ctx.posts) byTopic[x.lens.topic] = (byTopic[x.lens.topic] ?? 0) + 1;
        const suggested = ctx.posts.filter((x) => x.lens.signalSuggested).length;
        const mesh = ctx.posts.filter((x) => x.viaMesh).length;
        return {
          counts: { posts: ctx.posts.length, arrivedViaMesh: mesh, classifiedAs: byTopic, lensSuggestedReport: suggested },
          sample: ctx.posts.slice(0, 3).map((x) => ({ text: x.content, topic: x.lens.topic, intent: x.lens.intent, severity: x.lens.severity })),
          text: `Lens read all ${ctx.posts.length} posts: ${byTopic[p.industry] ?? 0} are about ${p.industry.toLowerCase()}, ${suggested} look like a real problem.`,
        };
      });

      await step('likes', 'citizens', 'Others like the posts', async () => {
        const pairs = [];
        const pool = await many(`SELECT id FROM users WHERE suspended_at IS NULL ORDER BY random() LIMIT 400`);
        for (let i = 0; i < p.likes && pool.length; i++) pairs.push([rnd.pick(pool).id, rnd.pick(ctx.posts).id]);
        const n = await tx((db) => insertLikes(db, pairs));
        return { counts: { likes: n }, text: `${n} likes. Likes never count as voices.` };
      });

      // ── reports, counting, grouping ───────────────────────────────
      await step('reports', 'count', 'People report it', async () => {
        const reporterPosts = ctx.posts.slice(0, p.reporters);
        const results = [];
        await tx(async (db) => {
          for (let i = 0; i < p.reporters; i++) {
            const spot = { lat: reporterPosts[i].lat, lng: reporterPosts[i].lng };
            results.push(await createSignal(db, {
              id: randomUUID(), postId: reporterPosts[i].id, category: p.industry, severity: p.severity, title: p.title,
              summary: reporterPosts[i].content, place: p.place.name, ...spot, visibility: 'PUBLIC',
            }, { userId: ctx.reporters[i].id }, { isDemo: true }));
          }
          for (let i = 0; i < p.repeats; i++) {
            const who = ctx.reporters[i % ctx.reporters.length];
            const spot = rnd.jitterKm(ctx.spot.lat, ctx.spot.lng, 0.3);
            results.push(await createSignal(db, {
              id: randomUUID(), category: p.industry, severity: p.severity, title: p.title, summary: 'Reporting again — still not fixed',
              place: p.place.name, ...spot, visibility: 'PUBLIC',
            }, { userId: who.id }, { isDemo: true }));
          }
        });
        const caseIds = [...new Set(results.map((r) => r.signal.case_id))];
        const signalIds = results.map((r) => r.signal.id);
        const created = (await many(`SELECT DISTINCT case_id FROM case_events WHERE kind = 'CREATED' AND case_id = ANY($1) AND data->>'signalId' = ANY($2)`,
          [caseIds, signalIds])).map((r) => r.case_id);
        await q(`UPDATE signals SET sim_run_id = $1, created_at = now() - (random() * $2::int * interval '1 minute') WHERE id = ANY($3)`,
          [run.id, p.spreadMinutes, signalIds]);
        if (created.length) {
          await q(`UPDATE cases c SET sim_run_id = $1, created_at = (SELECT min(created_at) FROM signals WHERE case_id = c.id) WHERE id = ANY($2)`, [run.id, created]);
          await q(`UPDATE case_events e SET created_at = (SELECT created_at FROM cases WHERE id = e.case_id) WHERE case_id = ANY($1) AND kind = 'CREATED'`, [created]);
        }
        ctx.caseIds = caseIds;
        ctx.joinedExisting = caseIds.filter((id) => !created.includes(id));
        return {
          counts: { reportsFiled: results.length, firstReports: p.reporters, repeatReports: p.repeats, casesTouched: caseIds.length, casesOpened: created.length },
          text: `${results.length} reports filed (${p.repeats} of them by people who had already reported).`,
        };
      });

      await step('count', 'count', 'Every voice counted once', async () => {
        const c = await one(`SELECT * FROM cases WHERE id = $1`, [ctx.caseIds[0]]);
        ctx.case = c;
        const sig = await one(`SELECT count(*)::int AS reports, count(DISTINCT reporter_id)::int AS people,
          count(*) FILTER (WHERE sim_run_id = $2)::int AS from_run FROM signals WHERE case_id = $1`, [c.id, run.id]);
        const pl = await pulse({ window: '24h', scope: { industry: p.industry } });
        const recent = pl.series.slice(-3);
        const busiest = Math.max(0, ...recent.map((b) => b.voices));
        const peakNow = recent.some((b) => b.peak);
        const likesOnRun = await one(`SELECT count(*)::int AS n FROM likes l JOIN posts x ON x.id = l.post_id WHERE x.sim_run_id = $1`, [run.id]);
        return {
          caseId: c.id, caseNo: c.case_no,
          counts: {
            postsWritten: ctx.posts.length, reportsFiled: sig.from_run, distinctReporters: p.reporters,
            duplicatesDiscounted: sig.reports - c.independent_reports, independentVoicesOnCase: c.independent_reports,
            alreadyOnCaseBefore: c.independent_reports - p.reporters, likesIgnored: likesOnRun.n, bystandersInPulseOnly: p.bystanders,
            busiestRecentHour: busiest, peakDetected: peakNow,
            confidence: c.confidence, severity: c.severity,
          },
          ledger: [
            ['Posts written', ctx.posts.length, 'every post, from reporters and bystanders'],
            ['Reports filed', sig.from_run, 'including repeat reports'],
            ['Repeat reports discounted', sig.reports - c.independent_reports, 'the same person reporting again counts once'],
            ['Independent voices on the case', c.independent_reports, 'what decides confidence'],
            ['Likes', likesOnRun.n, 'never counted — popularity is not evidence'],
            ['Bystander voices', p.bystanders, 'count in Opinion Pulse, not on the case'],
            ['Most people in one recent hour', busiest, `${p.industry.toLowerCase()} pulse, reporters and bystanders together`],
            ['Peak detected', peakNow ? 'yes' : 'no', 'z-score ≥ 2.5 over the trailing baseline and ≥ 3 people'],
            ['Confidence', c.confidence, 'LOW < 2 voices ≤ MEDIUM < 5 ≤ HIGH'],
          ],
          text: ctx.joinedExisting.length
            ? `Joined existing case #${c.case_no}: ${c.independent_reports} independent voices in total.`
            : `Case #${c.case_no} opened with ${c.independent_reports} independent voices — ${c.confidence.toLowerCase()} confidence.`,
          pulse: pl.series.slice(-24).map((b) => ({ bucket: b.bucket, voices: b.voices, peak: b.peak })),
        };
      });

      // ── hand it to an account and stop: the rest is for a person to do ──
      if (p.assignTo) {
        await step('assign', 'human', 'You assign it to an account', async () => {
          const acct = await one(`SELECT id, name, kind, handle, industry FROM entities WHERE id = $1 AND status = 'VERIFIED'`, [p.assignTo]);
          if (!acct) throw new Error('That account is not verified');
          await tx((db) => routeCase(db, ctx.case.id, acct.id, { type: 'ADMIN', role: 'ADMIN', userId: admin.id, label: 'NEXA Admin' }, { note: 'assigned from the simulator' }));
          ctx.case = await one(`SELECT * FROM cases WHERE id = $1`, [ctx.case.id]);
          ctx.assigned = acct;
          return {
            text: `Case #${ctx.case.case_no} is now with ${acct.name}. Its Industry AI will draft an answer; a person at that account approves it in the Industry portal.`,
            account: { id: acct.id, name: acct.name, kind: acct.kind, handle: acct.handle },
          };
        });
      }
      if (p.handOff) {
        trace.push({ key: 'handoff', lane: 'org', title: 'Over to the account', at: Date.now() - t0, ms: 0,
          text: ctx.assigned
            ? `Nothing else happens automatically. Open the Industry portal as ${ctx.assigned.name} to answer, or watch its Industry AI draft the reply.`
            : 'Nothing else happens automatically. Match it to an account on the Problems page, then work it in the Industry portal.' });
        await step('supreme', 'supreme', 'Level 1 · Supreme reviews it against the whole system', async () => {
          const r = await supremeEngine(ctx.case);
          return { text: r.message, counts: r.system };
        });
        return;
      }

      // ── Level 2: Industry ───────────────────────────────────────
      if (p.ensureOrganisation) {
        const org = await ensureOrganisation(run.id, p.industry, rnd);
        if (org.created) {
          trace.push({ key: 'org-created', lane: 'industry', title: 'No organisation existed', at: Date.now() - t0, ms: 0,
            text: `No verified ${p.industry.toLowerCase()} organisation existed, so the simulator created ${org.entity.name}. In real life this case would stay unserved.` });
        }
      }
      const l2 = await step('industry', 'industry', 'Level 2 · Industry AI reads the industry', async () => {
        if (ctx.case.entity_id) return { text: 'Already routed to an organisation — no routing needed.', counts: {} };
        const r = await industryEngine(ctx.case);
        ctx.route = r.rec?.kind === 'ROUTE' ? r.rec : null;
        return {
          text: r.lines.join(' '),
          counts: { gap: r.findings.gap, organisations: r.findings.organisations, recurringCasesHere: r.findings.recurring, similarOpenCases: r.findings.similar },
          candidates: r.findings.candidates,
          recommendation: r.rec ? { kind: r.rec.kind, summary: r.rec.summary, reason: r.rec.reason } : null,
          velocity: r.intel.algorithms.velocity,
        };
      });

      if (ctx.route) {
        await step('approve-route', 'human', 'A person approves the route', async () => {
          if (!p.autoApprove) return { text: 'Waiting in the admin approval queue.', waiting: true };
          await tx((db) => decide(db, ctx.route.id, { userId: admin.id, role: 'ADMIN', requestId: `sim:${run.id}` }, { decision: 'APPROVE', note: 'Simulated approval' }));
          ctx.case = await one(`SELECT * FROM cases WHERE id = $1`, [ctx.case.id]);
          return { text: `Admin approved. Case #${ctx.case.case_no} is now ${ctx.case.status.toLowerCase()}.`, status: ctx.case.status };
        });
      } else if (!ctx.case.entity_id) {
        trace.push({ key: 'unserved', lane: 'industry', title: 'Nobody can take it', at: Date.now() - t0, ms: 0, text: l2.text });
      }

      // ── Level 3: Organisation ───────────────────────────────────
      if (ctx.case.entity_id && ctx.case.status === 'ROUTED') {
        const entity = await one(`SELECT e.*, (SELECT id FROM users WHERE entity_id = e.id AND role = 'VERIFIED' LIMIT 1) AS op_id FROM entities e WHERE e.id = $1`, [ctx.case.entity_id]);
        ctx.org = entity;
        ctx.orgActor = { type: 'ENTITY', role: 'VERIFIED', userId: entity.op_id, entityId: entity.id, label: entity.name, requestId: `sim:${run.id}` };
        const draft = await step('org', 'org', 'Level 3 · Organisation AI drafts a response', async () => {
          const r = await organisationEngine(ctx.case, entity);
          ctx.draft = r.rec;
          return { text: `Draft for ${entity.name}: "${r.text}"`, draft: r.text, organisation: entity.name };
        });
        await step('approve-response', 'human', `${entity.name} approves`, async () => {
          if (!p.autoApprove || !entity.op_id) return { text: 'Waiting in the organisation\'s approval queue.', waiting: true };
          await tx((db) => decide(db, ctx.draft.id, { userId: entity.op_id, role: 'VERIFIED', entityId: entity.id, entityName: entity.name, requestId: `sim:${run.id}` }, { decision: 'APPROVE', note: 'Simulated approval' }));
          const notified = await one(`SELECT count(DISTINCT n.user_id)::int AS people, count(*)::int AS n FROM notifications n
            WHERE n.ref = $1 AND n.user_id IN (SELECT reporter_id FROM signals WHERE case_id = $2)`, [`case:${ctx.case.id}`, ctx.case.id]);
          ctx.case = await one(`SELECT * FROM cases WHERE id = $1`, [ctx.case.id]);
          return { text: `Published. ${notified.people} reporters were notified (${notified.n} notifications). Case is ${ctx.case.status.toLowerCase()}.`, counts: { reportersNotified: notified.people, notifications: notified.n }, published: draft.draft };
        });

        if (p.autoApprove && p.outcome !== 'open') {
          await step('work', 'org', 'The organisation does the work', async () => {
            await tx(async (db) => {
              await transition(db, ctx.case.id, 'IN_PROGRESS', ctx.orgActor, { message: 'Field team on site' });
              const text = fill(RESPONSES.action, { place: p.place.name, fix: RESPONSES.fixes[p.industry] });
              await postEntityUpdate(db, ctx.case.id, 'ACTION', text, ctx.orgActor);
              await transition(db, ctx.case.id, 'ACTION_TAKEN', ctx.orgActor, { message: 'Work completed' });
              await transition(db, ctx.case.id, OUTCOME_STATUS[p.outcome], ctx.orgActor, { message: p.outcome === 'partly' ? 'Organisation reports: partly fixed' : 'Organisation reports: fixed' });
            });
            ctx.case = await one(`SELECT * FROM cases WHERE id = $1`, [ctx.case.id]);
            return { text: `In progress → action taken → the organisation marks it ${ctx.case.status.toLowerCase().replace('_', ' ')}.`, status: ctx.case.status };
          });

          await step('feedback', 'community', 'The people who reported it say whether it is fixed', async () => {
            const res = await tx(async (db) => {
              let last = null;
              for (const r of ctx.reporters) {
                const verdict = rnd.weighted(VERDICT_MIX[p.outcome]);
                last = await recordFeedback(db, ctx.case.id, r.id, verdict, verdict === 'NO' && rnd.chance(0.3) ? 'Still the same as before' : '');
              }
              return last;
            });
            ctx.feedback = res;
            return {
              counts: { yes: res.tally.yes, partial: res.tally.partial, no: res.tally.no, total: res.tally.total },
              text: `${res.tally.yes} say fixed, ${res.tally.partial} partly, ${res.tally.no} not fixed.${res.reopen ? ' Most say it is not fixed — reopening is proposed.' : ''}`,
              reopen: res.reopen,
            };
          });

          if (ctx.feedback?.reopen === 'SUGGESTED') {
            await step('reopen', 'human', 'A person reopens the case', async () => {
              const rec = await one(`SELECT id FROM recommendations WHERE case_id = $1 AND kind = 'REOPEN' AND status = 'PENDING'`, [ctx.case.id]);
              if (!p.autoApprove || !rec) return { text: 'Reopen proposal waiting for an admin.', waiting: true };
              await tx((db) => decide(db, rec.id, { userId: admin.id, role: 'ADMIN', requestId: `sim:${run.id}` }, { decision: 'APPROVE', note: 'Simulated approval' }));
              ctx.case = await one(`SELECT * FROM cases WHERE id = $1`, [ctx.case.id]);
              return { text: `Reopened. The community's "not fixed" outweighed the organisation's report.`, status: ctx.case.status };
            });
          }
        }
      }

      // ── Level 1: Supreme ────────────────────────────────────────
      await step('supreme', 'supreme', 'Level 1 · Supreme reviews it against the whole system', async () => {
        const r = await supremeEngine(ctx.case);
        return { text: r.message, counts: r.system };
      });
    });

    // ── what the run touched, row by row ────────────────────────────
    const c = await one(`SELECT * FROM cases WHERE id = $1`, [ctx.case.id]);
    const touched = await one(`SELECT
      (SELECT count(*) FROM users WHERE sim_run_id = $1)::int AS people,
      (SELECT count(*) FROM posts WHERE sim_run_id = $1)::int AS posts,
      (SELECT count(*) FROM likes l JOIN posts x ON x.id = l.post_id WHERE x.sim_run_id = $1)::int AS likes,
      (SELECT count(*) FROM signals WHERE sim_run_id = $1)::int AS reports,
      (SELECT count(*) FROM case_events WHERE case_id = $2)::int AS timeline_entries,
      (SELECT count(*) FROM case_events WHERE case_id = $2 AND public)::int AS public_entries,
      (SELECT count(*) FROM case_events WHERE case_id = $2 AND NOT public)::int AS internal_entries,
      (SELECT count(*) FROM recommendations WHERE case_id = $2)::int AS recommendations,
      (SELECT count(*) FROM recommendations WHERE case_id = $2 AND status = 'APPROVED')::int AS approved,
      (SELECT count(*) FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.sim_run_id = $1)::int AS notifications,
      (SELECT count(*) FROM feedback WHERE case_id = $2)::int AS feedback,
      (SELECT count(*) FROM audit_log WHERE request_id = $3 OR target = $2::text)::int AS audit_entries`, [run.id, c.id, `sim:${run.id}`]);
    const recs = await many(`SELECT source, kind, status, summary FROM recommendations WHERE case_id = $1 ORDER BY created_at`, [c.id]);
    const timeline = await many(`SELECT kind, actor_type, actor_label, message, public, created_at FROM case_events WHERE case_id = $1 ORDER BY id`, [c.id]);
    const stats = {
      case: { id: c.id, caseNo: c.case_no, title: c.title, status: c.status, voices: c.independent_reports, confidence: c.confidence, severity: c.severity, place: c.place, category: c.category },
      touched, recommendations: recs, timeline, totalMs: Date.now() - t0,
    };
    await finishRun(run.id, { stats, trace });
    return { runId: run.id, params: p, trace, stats };
  } catch (e) {
    await finishRun(run.id, { trace, error: e.message });
    throw e;
  }
}

export const catalog = () => ({
  templates: TEMPLATES.map((t) => ({ id: t.id, industry: t.industry, title: t.title, severity: t.severity, example: t.posts[0] })),
  places: PLACES.map((pl) => pl.name),
  outcomes: OUTCOMES,
});
