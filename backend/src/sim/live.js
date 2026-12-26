// Live simulation — a simulated city that keeps running until you stop it.
//
// Every tick one thing happens, the way it would in real life: someone posts, reports a problem, tags an
// account; an account's Industry AI drafts a reply or a response and a (simulated) person approves it; work
// moves on; the people who reported say whether it is fixed; Supreme reviews reports, audits and briefs.
// Each step goes through the real services and is broadcast to the console as `sim.live`.
//
// Isolation: the run creates its own people and its own four accounts (a government office, a company, an
// NGO and a ward representative). It never acts for a real account. Nothing reaches connected AI.
import { randomUUID } from 'node:crypto';
import { many, one, q, tx } from '../db/pool.js';
import { bus, simulation } from '../realtime/bus.js';
import { log } from '../lib/log.js';
import { createSignal } from '../routes/civic.js';
import { postEntityUpdate, recordFeedback, routeCase, transition } from '../services/cases.js';
import { decide, propose } from '../services/recommendations.js';
import { answerSurvey, createSurvey, runAudit, sendBrief, submitReport } from '../services/accountability.js';
import { CHATTER, PLACES, RESPONSES, TEMPLATES, fill, rng } from './catalog.js';
import { createOrganisation, createPeople, finishRun, insertLikes, insertPosts, newRun } from './engine.js';
import { config } from '../config.js';
import { haversineKm } from '../intelligence/peaks.js';

export const SPEEDS = { slow: 20, normal: 60, fast: 180 };   // actions per minute
const MAX_MINUTES = Number(process.env.LIVE_SIM_MAX_MINUTES || 60);

const ACCOUNTS = [
  { key: 'office', name: 'City Works Office', tag: 'cityworks', kind: 'GOVERNMENT', industry: 'INFRASTRUCTURE', district: 'central' },
  { key: 'buses', name: 'Metro Bus Company', tag: 'metrobus', kind: 'COMPANY', industry: 'TRANSPORT', district: 'north' },
  { key: 'ngo', name: 'Clean Streets NGO', tag: 'cleanstreets', kind: 'NGO', industry: 'ENVIRONMENT', district: 'south' },
  { key: 'ward', name: 'Ward 7 Councillor', tag: 'ward7', kind: 'REPRESENTATIVE', industry: 'GOVERNANCE', district: 'west' },
];
const HEALTH_ACCOUNT = { key: 'clinic', name: 'Public Health Unit', tag: 'healthunit', kind: 'GOVERNMENT', industry: 'HEALTH', district: 'central' };

let live = null;   // the one running simulation

const emptyStats = () => ({
  actions: 0, people: 0, posts: 0, likes: 0, reports: 0, repeats: 0, cases: 0, routed: 0, answered: 0, inProgress: 0,
  fixed: 0, confirmed: 0, disputed: 0, reopened: 0, tags: 0, tagReplies: 0, surveys: 0, surveyAnswers: 0,
  aiDrafts: 0, approvals: 0, reports_to_supreme: 0, briefs: 0, auditRuns: 0, errors: 0,
});

function emit(kind, lane, text, extra = {}) {
  if (!live) return;
  const e = { id: ++live.seq, at: new Date().toISOString(), kind, lane, text, ...extra };
  live.events.unshift(e);
  live.events.length = Math.min(live.events.length, 200);
  live.perMinute.push(Date.now());
  bus.emit('event', { event: 'sim.live', data: { ...e, stats: live.stats }, live: { audience: 'admin' }, at: e.at });
}

const pick = (arr) => arr[Math.floor(live.rnd.next() * arr.length)];

/** A spot at the place that won't merge into someone else's open case (only into this run's own). */
async function freshSpot(industry, place) {
  const open = await many(`SELECT lat, lng FROM cases WHERE category = $1 AND status NOT IN ('CLOSED','RESOLVED') AND lat IS NOT NULL
    AND updated_at >= now() - make_interval(hours => $2) AND sim_run_id IS DISTINCT FROM $3`, [industry, config.clusterWindowHours, live.runId]);
  const clear = (pt) => open.every((c) => haversineKm(pt, c) > config.clusterRadiusKm + 0.6);
  const base = live.rnd.jitterKm(place.lat, place.lng, 0.2);
  if (clear(base)) return base;
  for (let ring = 1; ring <= 8; ring++) {
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * 2 * Math.PI;
      const pt = { lat: place.lat + Math.sin(a) * ring * 4 / 111, lng: place.lng + Math.cos(a) * ring * 4 / 111 };
      if (clear(pt)) return pt;
    }
  }
  return base;
}

async function setup(runId, adminId) {
  return tx(async (db) => {
    const people = await createPeople(db, runId, 240, live.rnd);
    const accounts = {};
    for (const [i, a] of [...ACCOUNTS, HEALTH_ACCOUNT].entries()) {
      const op = people[people.length - 1 - i];
      const e = await createOrganisation(db, runId, a.industry, a.name, a.district, op);
      const u = await db.one(`UPDATE entities SET kind = $2, handle = nexa_entity_handle($3, id), description = 'Simulated account (live simulation)'
        WHERE id = $1 RETURNING handle`, [e.id, a.kind, a.tag]);
      accounts[a.key] = { ...e, handle: u.handle, kind: a.kind, opId: op.id };
    }
    return { people: people.slice(0, people.length - 5), accounts, adminId };
  });
}

// ── what can happen in one tick ───────────────────────────────────────
const ACTIONS = {
  async chatter() {
    const place = pick(PLACES);
    const who = pick(live.world.people);
    const [p] = await tx((db) => insertPosts(db, live.runId, [{ authorId: who.id, content: fill(pick(CHATTER), { place: place.name }), place: place.name, ...live.rnd.jitterKm(place.lat, place.lng, 0.8) }]));
    live.stats.posts++;
    if (live.rnd.chance(0.5)) {
      const n = await tx((db) => insertLikes(db, Array.from({ length: live.rnd.int(1, 6) }, () => [pick(live.world.people).id, p.id])));
      live.stats.likes += n;
    }
    emit('post', 'citizens', `Someone in ${place.name} posted: "${p.content}"`, { place: place.name, lat: p.lat, lng: p.lng });
  },

  async report() {
    // most reports pile onto a few live problems, so cases grow and peaks form
    let inc = live.rnd.chance(0.65) && live.incidents.length ? pick(live.incidents) : null;
    if (!inc) {
      const t = live.rnd.weighted(TEMPLATES.map((x) => [x, ['INFRASTRUCTURE', 'TRANSPORT', 'ENVIRONMENT', 'GOVERNANCE', 'HEALTH'].includes(x.industry) ? 3 : 0.4]));
      const place = pick(PLACES);
      inc = { template: t, place, spot: await freshSpot(t.industry, place), reporters: new Set() };
      live.incidents.push(inc);
      if (live.incidents.length > 8) live.incidents.shift();
    }
    const fresh = live.world.people.filter((u) => !inc.reporters.has(u.id));
    const repeat = inc.reporters.size && live.rnd.chance(0.12);
    const who = repeat ? live.world.people.find((u) => inc.reporters.has(u.id)) : pick(fresh);
    const text = fill(pick(inc.template.posts), { place: inc.place.name });
    const r = await tx(async (db) => {
      const [p] = await insertPosts(db, live.runId, [{ authorId: who.id, content: text, place: inc.place.name, ...live.rnd.jitterKm(inc.spot.lat, inc.spot.lng, 0.15), viaMesh: live.rnd.chance(0.1) }]);
      const s = await createSignal(db, {
        id: randomUUID(), postId: repeat ? undefined : p.id, category: inc.template.industry, severity: inc.template.severity, title: inc.template.title,
        summary: text, place: inc.place.name, lat: p.lat, lng: p.lng, visibility: 'PUBLIC',
      }, { userId: who.id }, { isDemo: true });
      await db.q(`UPDATE signals SET sim_run_id = $1 WHERE id = $2`, [live.runId, s.signal.id]);
      await db.q(`UPDATE cases SET sim_run_id = $1 WHERE id = $2 AND sim_run_id IS NULL
        AND EXISTS (SELECT 1 FROM case_events WHERE case_id = $2 AND kind = 'CREATED' AND data->>'signalId' = $3)`, [live.runId, s.signal.case_id, s.signal.id]);
      return { p, s };
    });
    inc.reporters.add(who.id);
    inc.caseId = r.s.signal.case_id;
    const c = await one(`SELECT case_no, title, independent_reports, (SELECT count(*) FROM signals WHERE case_id = $1)::int AS reports FROM cases WHERE id = $1`, [inc.caseId]);
    const into = c.title === inc.template.title ? `case #${c.case_no}` : `case #${c.case_no} "${c.title}" (same kind of problem nearby, grouped)`;
    live.stats.posts++; live.stats.reports++;
    if (repeat) live.stats.repeats++;
    if (c.reports === 1) live.stats.cases++;
    emit('report', 'count', repeat
      ? `Someone reported "${inc.template.title}" at ${inc.place.name} again — still ${c.independent_reports} voices on ${into}; a person counts once.`
      : `New report: "${inc.template.title}" at ${inc.place.name} — ${into} now has ${c.independent_reports} voice${c.independent_reports === 1 ? '' : 's'}.`,
    { place: inc.place.name, lat: r.p.lat, lng: r.p.lng, caseId: inc.caseId, voices: c.independent_reports, severity: inc.template.severity });
  },

  async tag() {
    const acct = pick(Object.values(live.world.accounts));
    const place = pick(PLACES);
    const who = pick(live.world.people);
    const asks = {
      GOVERNMENT: `@${acct.handle} the footpath near ${place.name} is broken, please fix it`,
      COMPANY: `@${acct.handle} the bus to ${place.name} was late again today`,
      NGO: `@${acct.handle} garbage is piling up near ${place.name}, can your volunteers help?`,
      REPRESENTATIVE: `@${acct.handle} streetlights on our lane in ${place.name} have been off for days`,
    };
    const text = acct.industry === 'HEALTH' ? `@${acct.handle} mosquito breeding near ${place.name}, please send a team` : asks[acct.kind];
    const [p] = await tx(async (db) => {
      const { createPost } = await import('../services/posts.js');
      const id = randomUUID();
      await createPost(db, { id, content: text, visibility: 'PUBLIC', place: place.name, ...live.rnd.jitterKm(place.lat, place.lng, 0.5) }, { userId: who.id }, { isDemo: true });
      await db.q(`UPDATE posts SET sim_run_id = $1 WHERE id = $2`, [live.runId, id]);
      return [{ id }];
    });
    live.stats.posts++; live.stats.tags++;
    emit('tag', 'citizens', `Tagged ${acct.name}: "${text}"`, { place: place.name, lat: place.lat, lng: place.lng });
    // the account's Industry AI drafts a reply; a person approves it a moment later
    const reply = acct.kind === 'COMPANY' ? 'Sorry about the delay — we have flagged the route and will update you here.' : 'Thanks for tagging us. It is logged and a team is assigned; we will post the next update here.';
    const rec = await tx((db) => propose(db, { target: { entityId: acct.id, postId: p.id }, source: 'AGENT', kind: 'REPLY', summary: 'Reply to a tag', payload: { postId: p.id, text: reply } }));
    live.stats.aiDrafts++;
    emit('ai', 'industry', `${acct.name}'s Industry AI drafted a reply.`, { account: acct.name });
    live.later.push({ at: Date.now() + live.rnd.int(2, 6) * live.tickMs, run: async () => {
      await tx((db) => decide(db, rec.id, { userId: acct.opId, role: 'VERIFIED', entityId: acct.id, entityName: acct.name, requestId: `live:${live.runId}` }, { decision: 'APPROVE' }));
      live.stats.tagReplies++; live.stats.approvals++;
      emit('approve', 'human', `${acct.name} approved the reply; it is now public under the account's name.`, { account: acct.name });
    } });
  },

  async route() {
    const c = await one(`SELECT c.id, c.case_no, c.title, c.category, c.place, c.independent_reports FROM cases c
      WHERE c.sim_run_id = $1 AND c.entity_id IS NULL AND c.status IN ('DETECTED','VERIFYING') AND NOT (c.id = ANY($2::uuid[]))
      ORDER BY c.independent_reports DESC LIMIT 1`, [live.runId, live.unserved]);
    if (!c) return false;
    const acct = Object.values(live.world.accounts).find((a) => a.industry === c.category);
    if (!acct) {
      emit('unserved', 'supreme', `Supreme: no account serves ${c.category.toLowerCase()} — case #${c.case_no} "${c.title}" stays unrouted (unserved demand).`, { caseId: c.id });
      live.unserved.push(c.id);
      return true;
    }
    await tx((db) => routeCase(db, c.id, acct.id, { type: 'ADMIN', role: 'ADMIN', userId: live.world.adminId, label: 'NEXA Admin' }, { note: 'live simulation' }));
    live.stats.routed++; live.stats.approvals++;
    emit('route', 'supreme', `Supreme matched case #${c.case_no} "${c.title}" (${c.independent_reports} voices) to ${acct.name}; an admin approved.`, { caseId: c.id, account: acct.name });
    return true;
  },

  async respond() {
    const c = await one(`SELECT c.id, c.case_no, c.title, c.place, c.independent_reports, c.entity_id FROM cases c
      WHERE c.sim_run_id = $1 AND c.status = 'ROUTED' ORDER BY c.updated_at LIMIT 1`, [live.runId]);
    if (!c) return false;
    const acct = Object.values(live.world.accounts).find((a) => a.id === c.entity_id);
    const text = fill(RESPONSES.ack, { org: acct.name, voices: c.independent_reports, title: c.title, place: c.place });
    const rec = await tx((db) => propose(db, { target: { caseId: c.id }, source: 'AGENT', kind: 'RESPONSE', summary: `Acknowledge "${c.title}"`, payload: { text } }));
    live.stats.aiDrafts++;
    emit('ai', 'industry', `${acct.name}'s Industry AI drafted a public answer for case #${c.case_no}.`, { caseId: c.id });
    await tx((db) => decide(db, rec.id, { userId: acct.opId, role: 'VERIFIED', entityId: acct.id, entityName: acct.name, requestId: `live:${live.runId}` }, { decision: 'APPROVE' }));
    live.stats.answered++; live.stats.approvals++;
    emit('answer', 'org', `${acct.name} answered case #${c.case_no}: "${text.slice(0, 90)}…" — ${c.independent_reports} reporters notified.`, { caseId: c.id, account: acct.name });
    return true;
  },

  async work() {
    const c = await one(`SELECT c.id, c.case_no, c.title, c.status, c.entity_id FROM cases c
      WHERE c.sim_run_id = $1 AND c.status IN ('ACKNOWLEDGED','IN_PROGRESS','REOPENED') ORDER BY c.updated_at LIMIT 1`, [live.runId]);
    if (!c) return false;
    const acct = Object.values(live.world.accounts).find((a) => a.id === c.entity_id);
    const actor = { type: 'ENTITY', role: 'VERIFIED', userId: acct.opId, entityId: acct.id, label: acct.name, requestId: `live:${live.runId}` };
    if (c.status !== 'IN_PROGRESS') {
      await tx((db) => transition(db, c.id, 'IN_PROGRESS', actor, { message: 'Team on site' }));
      live.stats.inProgress++;
      emit('work', 'org', `${acct.name} started work on case #${c.case_no}.`, { caseId: c.id });
      return true;
    }
    await tx(async (db) => {
      await postEntityUpdate(db, c.id, 'ACTION', fill(RESPONSES.action, { place: '', fix: 'the reported problem was worked on' }).replace(' at :', ':'), actor);
      await transition(db, c.id, 'ACTION_TAKEN', actor, { message: 'Work completed' });
      await transition(db, c.id, 'RESOLVED', actor, { message: 'Account reports: fixed' });
    });
    live.stats.fixed++;
    emit('fixed', 'org', `${acct.name} marked case #${c.case_no} fixed — now the people who reported it decide.`, { caseId: c.id });
    return true;
  },

  async verdict() {
    const c = await one(`SELECT c.id, c.case_no, c.title FROM cases c WHERE c.sim_run_id = $1 AND c.status = 'RESOLVED'
      AND EXISTS (SELECT 1 FROM signals s WHERE s.case_id = c.id AND s.reporter_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.case_id = c.id AND f.user_id = s.reporter_id))
      ORDER BY c.updated_at LIMIT 1`, [live.runId]);
    if (!c) return false;
    const voters = await many(`SELECT DISTINCT s.reporter_id FROM signals s WHERE s.case_id = $1 AND s.reporter_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.case_id = $1 AND f.user_id = s.reporter_id)`, [c.id]);
    const goodFix = live.rnd.chance(0.7);
    let last = null;
    await tx(async (db) => {
      for (const v of voters) last = await recordFeedback(db, c.id, v.reporter_id, live.rnd.weighted(goodFix ? [['YES', 85], ['PARTIAL', 10], ['NO', 5]] : [['YES', 10], ['PARTIAL', 15], ['NO', 75]]), '');
    });
    const t = last.tally;
    if (t.yes > t.no) live.stats.confirmed++; else live.stats.disputed++;
    emit('verdict', 'community', `${t.yes} of the people who reported case #${c.case_no} say it is fixed, ${t.no} say it is not.`, { caseId: c.id, yes: t.yes, no: t.no });
    if (last.reopen === 'SUGGESTED') {
      const rec = await one(`SELECT id FROM recommendations WHERE case_id = $1 AND kind = 'REOPEN' AND status = 'PENDING'`, [c.id]);
      if (rec) {
        await tx((db) => decide(db, rec.id, { userId: live.world.adminId, role: 'ADMIN', requestId: `live:${live.runId}` }, { decision: 'APPROVE', note: 'live simulation' }));
        live.stats.reopened++; live.stats.approvals++;
        emit('reopen', 'supreme', `Supreme reopened case #${c.case_no}: the community says the fix did not work.`, { caseId: c.id });
      }
    }
    return true;
  },

  async survey() {
    const open = live.surveys.filter((s) => s.left > 0);
    if (!open.length || live.rnd.chance(0.15)) {
      const acct = pick(Object.values(live.world.accounts));
      const s = await tx((db) => createSurvey(db, acct.id, {
        title: `${acct.name.replace('LIVE ', '')}: what should we fix first?`,
        questions: [{ type: 'CHOICE', text: 'Most urgent', options: ['Roads', 'Drains', 'Lights', 'Buses'] }, { type: 'RATING', text: 'How are we doing (1–5)?' }],
      }, { source: 'AGENT', userId: acct.opId }));
      await q(`UPDATE surveys SET sim_run_id = $1 WHERE id = $2`, [live.runId, s.id]);
      live.surveys.push({ id: s.id, acct, left: live.rnd.int(8, 25), n: 0 });
      live.stats.surveys++;
      emit('survey', 'industry', `${acct.name} started a survey: "${s.title}".`, { account: acct.name });
      return true;
    }
    const s = pick(open);
    const who = pick(live.world.people);
    try {
      const r = await tx((db) => answerSurvey(db, s.id, who.id, { q1: pick(['Roads', 'Drains', 'Lights', 'Lights', 'Buses']), q2: live.rnd.int(1, 5) }));
      s.left--; live.stats.surveyAnswers++;
      emit('answer-survey', 'community', `Someone answered ${s.acct.name}'s survey — ${r.responses} answers so far (each person once).`, { account: s.acct.name });
    } catch { s.left--; }
    return true;
  },

  async supreme() {
    const acct = pick(Object.values(live.world.accounts));
    const step = live.supremeStep++ % 3;
    if (step === 0) {
      const r = await tx((db) => submitReport(db, { entityId: acct.id, days: 1, source: 'AGENT', narrative: `${acct.name} progress: working through matched cases and tags.` }));
      live.stats.reports_to_supreme++;
      emit('report-supreme', 'supreme', `${acct.name} sent Supreme a progress report — reviewed: ${r.review.status.replace('_', ' ')}${r.review.score != null ? ` (${r.review.score})` : ''}.`, { account: acct.name });
    } else if (step === 1) {
      const a = await runAudit();
      live.stats.auditRuns++;
      emit('audit', 'supreme', `Supreme audited every public answer: ${a.open.fail} failure(s), ${a.open.warn} warning(s) open across all accounts.`);
    } else {
      const b = await tx((db) => sendBrief(db, acct.id, { days: 1 }));
      live.stats.briefs++;
      emit('brief', 'supreme', `Supreme briefed ${acct.name}: ${b.summary}`, { account: acct.name });
    }
    return true;
  },
};

const WEIGHTS = [['report', 30], ['chatter', 18], ['tag', 10], ['route', 10], ['respond', 10], ['work', 9], ['verdict', 6], ['survey', 5], ['supreme', 4]];

async function tick() {
  if (!live || live.busy || live.stopping) return;
  const run = live;
  live.busy = true;
  try {
    await simulation.run({ silent: true, live: false, runId: live.runId }, async () => {
      const due = live.later.filter((l) => l.at <= Date.now());
      live.later = live.later.filter((l) => l.at > Date.now());
      for (const d of due) await d.run();
      let name = live.rnd.weighted(WEIGHTS);
      // fall back to reporting when there is nothing to route / answer / work on yet
      if ((await ACTIONS[name]()) === false) { name = 'report'; await ACTIONS.report(); }
      live.stats.actions++;
    });
  } catch (e) {
    if (live === run) {
      live.stats.errors++;
      log.warn('live_sim_step_failed', { message: e.message });
      emit('error', 'supreme', `A simulated step failed: ${e.message}`);
    }
  } finally {
    run.busy = false;
    if (live === run) {
      live.stats.people = live.world?.people.length ?? 0;
      if (Date.now() - live.startedAt > MAX_MINUTES * 60e3) await stopLive('time limit reached');
    }
  }
}

export async function startLive({ speed = 'normal', seed } = {}, admin) {
  if (live) return state();
  const perMinute = SPEEDS[speed] ?? SPEEDS.normal;
  const run = await newRun('LIVE', `Live city (${speed})`, { speed }, admin.id);
  live = {
    runId: run.id, speed, tickMs: Math.round(60000 / perMinute), startedAt: Date.now(), rnd: rng(seed ?? Date.now() % 1e9),
    stats: emptyStats(), events: [], perMinute: [], seq: 0, incidents: [], surveys: [], later: [], unserved: [], supremeStep: 0, busy: true, world: null, timer: null,
  };
  emit('start', 'supreme', `Live simulation started at ${perMinute} actions a minute. Simulated data is tagged and removable.`);
  try {
    live.world = await setup(run.id, admin.id);
  } catch (e) {
    live = null;
    await finishRun(run.id, { error: e.message });
    throw e;
  }
  live.stats.people = live.world.people.length;
  emit('setup', 'supreme', `Created ${live.world.people.length} people and 5 accounts: ${Object.values(live.world.accounts).map((a) => `${a.name.replace('LIVE ', '')} (@${a.handle})`).join(', ')}.`);
  live.busy = false;
  live.timer = setInterval(() => { tick().catch((e) => log.error('live_sim_tick_failed', { message: e.message })); }, live.tickMs);
  live.timer.unref?.();
  return state();
}

export async function stopLive(reason = 'stopped') {
  if (!live) return state();
  clearInterval(live.timer);
  live.stopping = true;
  // let a step that is already running finish, so nothing is left half-done
  for (let i = 0; i < 100 && live?.busy; i++) await new Promise((r) => setTimeout(r, 50));
  if (!live) return state();
  const ended = live;
  emit('stop', 'supreme', `Live simulation ${reason} after ${Math.round((Date.now() - ended.startedAt) / 1000)} s and ${ended.stats.actions} actions.`);
  live = null;
  await finishRun(ended.runId, { stats: { ...ended.stats, speed: ended.speed, seconds: Math.round((Date.now() - ended.startedAt) / 1000) } });
  return { running: false, lastRun: ended.runId, stats: ended.stats };
}

export function state() {
  if (!live) return { running: false };
  const cutoff = Date.now() - 60e3;
  live.perMinute = live.perMinute.filter((t) => t > cutoff);
  return {
    running: true, runId: live.runId, speed: live.speed, startedAt: new Date(live.startedAt).toISOString(),
    seconds: Math.round((Date.now() - live.startedAt) / 1000), eventsLastMinute: live.perMinute.length,
    stats: live.stats, events: live.events.slice(0, 80),
    accounts: live.world ? Object.values(live.world.accounts).map((a) => ({ id: a.id, name: a.name, handle: a.handle, kind: a.kind, industry: a.industry })) : [],
    maxMinutes: MAX_MINUTES,
  };
}

export const isLiveRunning = () => Boolean(live);
