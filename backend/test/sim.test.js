import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, close, makeOrg, makeUser, ok, resetDb } from './helpers.js';
import { one, q } from '../src/db/pool.js';
import { config } from '../src/config.js';
import { analyze } from '../src/intelligence/lens.js';
import { PLACES, SCALES, TEMPLATES, fill, rng } from '../src/sim/catalog.js';

before(resetDb);
after(close);

describe('simulation catalog', () => {
  test('every template is classified into its own industry and flagged as a problem', () => {
    for (const t of TEMPLATES) {
      for (const p of t.posts) {
        const a = analyze(fill(p, { place: 'Adyar' }));
        assert.equal(a.topic, t.industry, `${t.id}: "${p}" → ${a.topic}`);
        assert.equal(a.signalSuggested, true, `${t.id}: "${p}" not flagged`);
      }
    }
  });

  test('the generator is deterministic', () => {
    const a = rng(11); const b = rng(11);
    const seq = (r) => Array.from({ length: 20 }, () => r.int(0, 1000));
    assert.deepEqual(seq(a), seq(b));
    assert.ok(Object.keys(SCALES).length >= 3 && PLACES.length >= 10);
  });
});

describe('simulator API', () => {
  let admin;
  before(async () => {
    admin = await makeUser({ role: 'ADMIN' });
    await makeOrg('INFRASTRUCTURE', 'Sim Test Roads');
  });

  const scenario = (body) => api().post('/api/v1/admin/sim/scenario').set(admin.auth).send(body);

  test('admins only, and it can be switched off', async () => {
    const citizen = await makeUser();
    assert.equal((await api().get('/api/v1/admin/sim/catalog').set(citizen.auth)).status, 403);
    config.simulator = false;
    try {
      const r = await api().get('/api/v1/admin/sim/catalog').set(admin.auth);
      assert.equal(r.status, 403);
      assert.match(r.body.error.message, /turned off/);
    } finally {
      config.simulator = true;
    }
    const cat = ok(await api().get('/api/v1/admin/sim/catalog').set(admin.auth));
    assert.equal(cat.templates.length, TEMPLATES.length);
    assert.equal((await scenario({})).status, 422);
  });

  test('a problem the organisation fixes: counted once, routed, answered, confirmed', async () => {
    const out = ok(await scenario({ templateId: 'infra-pothole', place: 'Adyar', reporters: 12, repeats: 4, bystanders: 5, likes: 30, outcome: 'fixed', seed: 3 }), 201);
    const c = out.stats.case;
    assert.equal(c.status, 'RESOLVED');
    assert.equal(c.voices, 12, 'repeat reports and likes do not add voices');
    const count = out.trace.find((s) => s.key === 'count');
    assert.equal(count.counts.reportsFiled, 16);
    assert.equal(count.counts.duplicatesDiscounted, 4);
    const likes = out.trace.find((s) => s.key === 'likes').counts.likes;
    assert.ok(likes > 20 && likes <= 30, `${likes} likes (duplicates by the same person are dropped)`);
    assert.equal(count.counts.likesIgnored, likes);
    assert.deepEqual([...new Set(out.trace.map((s) => s.lane))].sort(), ['citizens', 'community', 'count', 'human', 'industry', 'org', 'supreme']);
    const recs = out.stats.recommendations.map((r) => `${r.source}:${r.kind}:${r.status}`);
    assert.deepEqual(recs, ['INDUSTRY:ROUTE:APPROVED', 'AGENT:RESPONSE:APPROVED']);
    const internal = await one(`SELECT count(*)::int AS n FROM case_events WHERE case_id = $1 AND kind = 'AI_ANALYSIS' AND NOT public`, [c.id]);
    assert.equal(internal.n, 3, 'one internal analysis per level');
    assert.equal(out.stats.touched.feedback, 12);
  });

  test('an organisation that claims a fix the community rejects gets the case reopened', async () => {
    const out = ok(await scenario({ templateId: 'infra-drain', place: 'Adyar', reporters: 20, repeats: 0, bystanders: 0, likes: 0, outcome: 'not_fixed', seed: 5 }), 201);
    assert.equal(out.stats.case.status, 'REOPENED');
    assert.ok(out.stats.recommendations.some((r) => r.source === 'SYSTEM' && r.kind === 'REOPEN' && r.status === 'APPROVED'));
  });

  test('a rehearsal starts its own case unless asked to join an open one', async () => {
    const first = ok(await scenario({ templateId: 'env-garbage', place: 'Porur', reporters: 3, outcome: 'open' }), 201);
    const second = ok(await scenario({ templateId: 'env-garbage', place: 'Porur', reporters: 3, outcome: 'open' }), 201);
    assert.ok(second.trace.some((x) => x.key === 'spot'));
    assert.notEqual(second.stats.case.id, first.stats.case.id);
    const joined = ok(await scenario({ templateId: 'env-garbage', place: 'Porur', reporters: 2, outcome: 'open', joinExisting: true }), 201);
    assert.equal(joined.stats.case.id, first.stats.case.id);
    assert.equal(joined.stats.case.voices, 5);
  });

  test('an industry with no organisation is created on request, or left unserved', async () => {
    const created = ok(await scenario({ templateId: 'commerce-overcharge', place: 'Mylapore', reporters: 3, outcome: 'open' }), 201);
    assert.ok(created.trace.some((s) => s.key === 'org-created'));
    assert.equal(created.stats.case.status, 'ACKNOWLEDGED');
    const unserved = ok(await scenario({ templateId: 'gov-certificate', place: 'Egmore', reporters: 3, outcome: 'open', ensureOrganisation: false }), 201);
    assert.ok(unserved.trace.some((s) => s.key === 'unserved'));
    assert.equal(unserved.stats.case.status, 'DETECTED');
    assert.deepEqual(unserved.stats.recommendations.map((r) => r.kind), ['NOTE']);
  });

  test('manual approval leaves proposals waiting for a person', async () => {
    const out = ok(await scenario({ templateId: 'transport-bus', place: 'Tambaram', reporters: 4, autoApprove: false, ensureOrganisation: true }), 201);
    assert.equal(out.stats.case.status, 'DETECTED');
    assert.ok(out.trace.find((s) => s.key === 'approve-route').waiting);
    const pending = ok(await api().get('/api/v1/admin/recommendations').set(admin.auth)).items;
    assert.ok(pending.some((r) => r.caseId === out.stats.case.id && r.kind === 'ROUTE' && r.source === 'INDUSTRY'));
  });

  test('free text is classified by Lens', async () => {
    const out = ok(await scenario({ text: 'Garbage dump burning near the lake, smoke everywhere, please clear it', place: 'Velachery', reporters: 3, outcome: 'fixed' }), 201);
    assert.equal(out.stats.case.category, 'ENVIRONMENT');
    assert.equal((await scenario({ text: 'lovely evening', reporters: 2 })).status, 422);
  });

  test('simulations never reach connected AI', async () => {
    const before = await one(`SELECT count(*)::int AS n FROM webhook_deliveries`);
    const creds = ok(await api().post('/api/v1/admin/supreme-apps').set(admin.auth).send({ name: 'Listener' }), 201);
    await q(`UPDATE agent_apps SET webhook_url = 'http://127.0.0.1:9/hook', webhook_events = $2 WHERE id = $1`,
      [creds.app.id, ['post.created', 'signal.created', 'case.created', 'case.updated', 'case.routed', 'feedback.received', 'recommendation.decided']]);
    ok(await scenario({ templateId: 'safety-dogs', place: 'Perambur', reporters: 5, outcome: 'fixed' }), 201);
    const afterRun = await one(`SELECT count(*)::int AS n FROM webhook_deliveries`);
    assert.equal(afterRun.n, before.n);
    // a real report still does
    const citizen = await makeUser();
    ok(await api().post('/api/v1/signals').set(citizen.auth).send({ id: crypto.randomUUID(), category: 'SAFETY', title: 'Real report', place: 'Somewhere', lat: 1, lng: 1 }), 201);
    assert.ok((await one(`SELECT count(*)::int AS n FROM webhook_deliveries`)).n > afterRun.n);
  });

  test('full-scale city: every number adds up, every algorithm is timed', async () => {
    const saved = { ...SCALES.small };
    Object.assign(SCALES.small, { users: 150, chatter: 600, incidents: 30, maxVoices: 25, likes: 500 });
    try {
      const start = ok(await api().post('/api/v1/admin/sim/load').set(admin.auth).send({ scale: 'small', days: 14 }), 202);
      assert.equal((await api().post('/api/v1/admin/sim/load').set(admin.auth).send({ scale: 'small' })).status, 409, 'one at a time');
      let run;
      for (let i = 0; i < 120; i++) {
        run = ok(await api().get(`/api/v1/admin/sim/runs/${start.runId}`).set(admin.auth));
        if (run.status !== 'RUNNING') break;
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.equal(run.status, 'DONE', run.error);
      const s = run.stats;
      const L = Object.fromEntries(s.ledger.map(([k, v]) => [k, v]));
      assert.equal(L['Simulated people'], 150);
      assert.ok(L['Cases formed'] > 0 && L['Cases formed'] <= L['Incidents planned']);
      assert.ok(L['Independent voices on cases'] <= L['Reports filed']);
      assert.ok(L.Posts >= 600);
      assert.equal(s.sweep.coverage, 1);
      assert.ok(s.pulse.peaks7d >= 1, 'the planted surge is detected');
      for (const k of ['pulse 7d', 'pulse 30d', 'responsiveness', 'system intelligence (all industries)', 'supreme full sweep']) assert.equal(typeof s.benchmark[k], 'number', k);
      assert.equal(s.industries.length, 9);
      const cmd = ok(await api().get('/api/v1/admin/command').set(admin.auth));
      assert.equal(cmd.matrix.length, 9);
      assert.ok(cmd.funnel.reported >= cmd.funnel.routed);
      assert.ok(cmd.map.length > 0);
      assert.ok(cmd.simulations.some((r) => r.id === start.runId));
      const runs = ok(await api().get('/api/v1/admin/sim/runs').set(admin.auth));
      assert.ok(runs.items.length >= 2);
    } finally {
      Object.assign(SCALES.small, saved);
    }
  });

  test('a problem can be handed to an account for a person to fix', async () => {
    const acct = await one(`SELECT id, name FROM entities WHERE status = 'VERIFIED' AND industry = 'INFRASTRUCTURE' LIMIT 1`);
    const out = ok(await scenario({ templateId: 'infra-streetlight', place: 'Guindy', reporters: 9, bystanders: 3, handOff: true, assignTo: acct.id }), 201);
    assert.equal(out.stats.case.status, 'ROUTED');
    assert.equal(out.stats.case.voices, 9);
    const assign = out.trace.find((s) => s.key === 'assign');
    assert.equal(assign.account.id, acct.id);
    assert.ok(out.trace.some((s) => s.key === 'handoff'));
    assert.ok(out.trace.some((s) => s.lane === 'supreme'), 'Supreme still reviews it');
    // nothing was answered on the account's behalf
    assert.equal(out.stats.recommendations.length, 0);
    assert.equal(out.stats.timeline.some((e) => e.kind === 'RESPONSE'), false);
    assert.equal((await one(`SELECT count(*)::int AS n FROM cases WHERE id = $1 AND first_response_at IS NULL`, [out.stats.case.id])).n, 1);
  });

  test('live simulation runs, streams, stops, and blocks clean-up while running', async () => {
    const since = (await one(`SELECT COALESCE(max(id), 0) AS id FROM webhook_deliveries`)).id;
    const start = ok(await api().post('/api/v1/admin/sim/live/start').set(admin.auth).send({ speed: 'fast' }), 201);
    assert.equal(start.running, true);
    assert.equal(start.accounts.length, 5);
    assert.ok(start.accounts.some((a) => a.kind === 'REPRESENTATIVE' && a.handle.startsWith('ward7')));
    await new Promise((r) => setTimeout(r, 7000));
    const st = ok(await api().get('/api/v1/admin/sim/live').set(admin.auth));
    assert.equal(st.running, true);
    assert.ok(st.stats.actions >= 5, JSON.stringify(st.stats));
    assert.equal(st.stats.errors, 0, JSON.stringify(st.events.filter((e) => e.kind === 'error')));
    assert.ok(st.events.length >= 5);
    assert.ok(st.events.every((e) => e.text && e.lane));
    const again = ok(await api().post('/api/v1/admin/sim/live/start').set(admin.auth).send({ speed: 'slow' }), 201);
    assert.equal(again.runId, start.runId, 'only one live simulation at a time');
    assert.equal((await api().delete('/api/v1/admin/sim').set(admin.auth)).status, 409);
    const citizen = await makeUser();
    assert.equal((await api().post('/api/v1/admin/sim/live/start').set(citizen.auth).send({})).status, 403);
    const stop = ok(await api().post('/api/v1/admin/sim/live/stop').set(admin.auth));
    assert.equal(stop.running, false);
    const run = await one(`SELECT kind, status FROM sim_runs WHERE id = $1`, [start.runId]);
    assert.deepEqual(run, { kind: 'LIVE', status: 'DONE' });
    const tagged = await one(`SELECT count(*)::int AS n FROM posts p WHERE p.sim_run_id = $1`, [start.runId]);
    assert.ok(tagged.n > 0);
    const deliveries = await one(`SELECT count(*)::int AS n FROM webhook_deliveries WHERE id > $1`, [since]);
    assert.equal(deliveries.n, 0, 'live simulation never reaches connected AI');
  });

  test('removing simulated data leaves real data intact', async () => {
    const citizen = await makeUser();
    const real = ok(await api().post('/api/v1/signals').set(citizen.auth).send({ id: crypto.randomUUID(), category: 'HEALTH', title: 'Real clinic problem', place: 'Real place', lat: 2, lng: 2 }), 201);
    const removed = ok(await api().delete('/api/v1/admin/sim').set(admin.auth));
    assert.ok(removed.people > 0 && removed.cases > 0);
    const left = await one(`SELECT
      (SELECT count(*) FROM users WHERE sim_run_id IS NOT NULL)::int AS u,
      (SELECT count(*) FROM posts WHERE sim_run_id IS NOT NULL)::int AS p,
      (SELECT count(*) FROM cases WHERE sim_run_id IS NOT NULL)::int AS c,
      (SELECT count(*) FROM sim_runs)::int AS r`);
    assert.deepEqual(left, { u: 0, p: 0, c: 0, r: 0 });
    assert.ok(await one('SELECT id FROM cases WHERE id = $1', [real.caseId]));
    assert.ok(await one('SELECT id FROM users WHERE id = $1', [admin.id]));
  });
});
