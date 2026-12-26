import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { api, close, makeOrg, makeUser, ok, post, resetDb, signal } from './helpers.js';
import { one, q } from '../src/db/pool.js';
import { dispatchOnce } from '../src/realtime/webhooks.js';
import { classifyTrend, gapScore, rankOrganisations, similarPairs, similarityMatrix } from '../src/intelligence/algorithms.js';
import { RESOURCES } from '../src/intelligence/sweep.js';

before(resetDb);
after(close);

const token = async (c, scope) => {
  const r = await api().post('/oauth/token').type('form').send({ grant_type: 'client_credentials', client_id: c.clientId, client_secret: c.clientSecret, ...(scope ? { scope } : {}) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { authorization: `Bearer ${r.body.access_token}` };
};

describe('algorithms (pure)', () => {
  test('trend: the enterprise system\'s 10 → 25 → 80 → 310 example is emerging', () => {
    assert.equal(classifyTrend([10, 25, 80, 310]), 'emerging');
    assert.equal(classifyTrend([10, 10, 14]), 'growing');
    assert.equal(classifyTrend([10, 10, 10]), 'stable');
    assert.equal(classifyTrend([10, 10, 4]), 'declining');
    assert.equal(classifyTrend([0, 0, 0]), 'no_activity');
    assert.equal(classifyTrend([0, 0, 1]), 'low_volume', 'one report is not a trend');
    assert.equal(classifyTrend([0, 0, 5]), 'emerging');
    assert.equal(classifyTrend([4]), 'insufficient_data');
  });

  test('gap score: no supply is full opportunity, spare capacity covers demand', () => {
    assert.deepEqual(gapScore({ affected: 0, organisations: 0, remainingCapacity: 0 }), { score: 0, label: 'no demand' });
    assert.deepEqual(gapScore({ affected: 12, organisations: 0, remainingCapacity: 0 }), { score: 1, label: 'high opportunity' });
    assert.deepEqual(gapScore({ affected: 10, organisations: 2, remainingCapacity: 20 }), { score: 0, label: 'well covered' });
    assert.deepEqual(gapScore({ affected: 10, organisations: 1, remainingCapacity: 5 }), { score: 0.5, label: 'undersupplied' });
  });

  test('similarity: same problem in other words matches, different problems do not', () => {
    const m = similarityMatrix(['Pothole on Main Road near market', 'Huge potholes on main road', 'Bus route 12 cancelled']);
    assert.ok(m[0][1] >= 0.3, `similar pair scored ${m[0][1]}`);
    assert.ok(m[0][2] < 0.1);
    assert.equal(m[1][1], 1);
    const pairs = similarPairs([{ t: 'Streetlight broken at Gate 3' }, { t: 'Gate 3 streetlight not working' }, { t: 'Flood near lake' }], { text: (x) => x.t });
    assert.equal(pairs.length, 1);
  });

  test('routing match: service area first, then spare capacity', () => {
    const ranked = rankOrganisations({ place: 'Anna Nagar' }, [
      { id: 'a', name: 'City Works', service_area: 'Adyar', open_cases: 0, cases_total: 0 },
      { id: 'b', name: 'North Works', service_area: 'Anna Nagar, Kilpauk', open_cases: 3, cases_total: 4, response_rate: 0.5 },
      { id: 'c', name: 'Full Works', service_area: 'Anna Nagar', open_cases: 10, cases_total: 10, response_rate: 1 },
    ], { capacity: 10 });
    assert.equal(ranked[0].entityId, 'b');
    assert.equal(ranked.some((r) => r.entityId === 'c'), false, 'an organisation with no spare capacity is not suggested');
  });
});

describe('three levels over the Graph API', () => {
  let admin; let infraA; let infraB; let transport; let reporter;
  let infraCase; let infraCase2; let transportCase; let industryCreds; let supremeCreds; let agentCreds;

  before(async () => {
    admin = await makeUser({ role: 'ADMIN' });
    infraA = await makeOrg('INFRASTRUCTURE', 'Infra North');
    infraB = await makeOrg('INFRASTRUCTURE', 'Infra South');
    transport = await makeOrg('TRANSPORT', 'City Buses');
    await q(`UPDATE entities SET service_area = 'Anna Nagar' WHERE id = $1`, [infraA.entity.id]);
    reporter = await makeUser();
    const other = await makeUser();
    infraCase = (await signal(reporter, { category: 'INFRASTRUCTURE', title: 'Pothole on Main Road', place: 'Anna Nagar', lat: 13.08, lng: 80.21 })).caseId;
    await signal(other, { category: 'INFRASTRUCTURE', title: 'Potholes on main road', place: 'Anna Nagar', lat: 13.09, lng: 80.21 });
    infraCase2 = (await signal(reporter, { category: 'INFRASTRUCTURE', title: 'Huge potholes main road', place: 'Anna Nagar', lat: 13.5, lng: 80.5 })).caseId;
    transportCase = (await signal(reporter, { category: 'TRANSPORT', title: 'Bus stop shelter collapsed', place: 'Anna Nagar', lat: 20, lng: 70 })).caseId;
    ok(await api().post(`/api/v1/admin/cases/${transportCase}/route`).set(admin.auth).send({ entityId: transport.entity.id }));
    await post(reporter, 'Big pothole on the road near the bridge again');
    await post(other, 'The bus was late again, traffic everywhere, SECRET-TRANSPORT-TEXT');

    industryCreds = ok(await api().post('/api/v1/admin/industry-apps').set(admin.auth).send({ name: 'Infra Industry AI', industry: 'INFRASTRUCTURE' }), 201).credentials;
    supremeCreds = ok(await api().post('/api/v1/admin/supreme-apps').set(admin.auth).send({ name: 'Supreme AI' }), 201).credentials;
    agentCreds = ok(await api().post('/api/v1/verified/agent-apps').set(transport.op.auth).send({ name: 'Bus AI' }), 201).credentials;
  });

  test('industry apps need a valid industry and only industry scopes', async () => {
    assert.equal((await api().post('/api/v1/admin/industry-apps').set(admin.auth).send({ name: 'No industry' })).status, 422);
    assert.equal((await api().post('/api/v1/admin/industry-apps').set(admin.auth).send({ name: 'X', industry: 'SPACE' })).status, 422);
    assert.equal((await api().post('/api/v1/admin/industry-apps').set(admin.auth).send({ name: 'X', industry: 'HEALTH', scopes: ['sweep:read'] })).status, 422);
    assert.equal((await api().post('/api/v1/admin/industry-apps').set(infraA.op.auth).send({ name: 'X', industry: 'HEALTH' })).status, 403);
    assert.match(industryCreds.clientId, /^nxi_/);
    const list = ok(await api().get('/api/v1/admin/supreme-apps').set(admin.auth));
    assert.equal(list.industryApps.length, 1);
    assert.equal(list.industryApps[0].industry, 'INFRASTRUCTURE');
    assert.equal(list.items.length, 1);
    assert.deepEqual(Object.keys(list.levels), ['SUPREME', 'INDUSTRY', 'AGENT']);
    // an organisation cannot manage admin-level apps, and admins cannot touch org agents through these routes
    assert.equal((await api().patch(`/api/v1/verified/agent-apps/${list.industryApps[0].id}`).set(infraA.op.auth).send({ status: 'PAUSED' })).status, 404);
    assert.equal((await api().patch(`/api/v1/admin/industry-apps/${list.agents[0].id}`).set(admin.auth).send({ status: 'PAUSED' })).status, 404);
  });

  test('/me describes the level', async () => {
    const me = ok(await api().get('/graph/v1/me').set(await token(industryCreds)));
    assert.equal(me.level.kind, 'INDUSTRY');
    assert.equal(me.level.label, 'Sector desk');
    assert.equal(me.level.level, 1);
    assert.equal(me.level.industry, 'INFRASTRUCTURE');
    assert.deepEqual(me.level.canPropose, ['NOTE', 'ROUTE']);
    const sup = ok(await api().get('/graph/v1/me').set(await token(supremeCreds)));
    assert.equal(sup.level.level, 1);
    assert.ok(sup.grantedScopes.includes('sweep:read'));
    const org = ok(await api().get('/graph/v1/me').set(await token(agentCreds)));
    assert.equal(org.level.level, 2);
    assert.equal(org.level.label, 'Industry AI');
    assert.ok(org.level.canPropose.includes('REPLY') && org.level.canPropose.includes('SURVEY'));
  });

  test('industry sees its whole industry across organisations, and nothing raw from others', async () => {
    const t = await token(industryCreds);
    const cases = ok(await api().get('/graph/v1/cases').set(t)).data;
    assert.ok(cases.length >= 2);
    assert.ok(cases.every((c) => c.category === 'INFRASTRUCTURE'));
    assert.equal((await api().get(`/graph/v1/cases/${transportCase}`).set(t)).status, 403);
    assert.equal((await api().get('/graph/v1/cases?category=TRANSPORT').set(t)).status, 403);
    const unrouted = ok(await api().get('/graph/v1/cases?unrouted=true').set(t)).data;
    assert.ok(unrouted.every((c) => !c.entity));
    const detail = ok(await api().get(`/graph/v1/cases/${infraCase}`).set(t)).data;
    assert.equal(detail.reports.length, 2);
    assert.equal(/reporter_id|reporter_device_id|email/.test(JSON.stringify(detail)), false);

    const signals = ok(await api().get('/graph/v1/signals').set(t)).data;
    assert.ok(signals.length >= 3 && signals.every((s) => s.category === 'INFRASTRUCTURE'));
    assert.equal((await api().get('/graph/v1/signals?category=TRANSPORT').set(t)).status, 403);

    const posts = ok(await api().get('/graph/v1/posts').set(t)).data;
    assert.ok(posts.length >= 1 && posts.every((p) => p.topic === 'INFRASTRUCTURE'));
    const orgs = ok(await api().get('/graph/v1/entities').set(t)).data;
    assert.deepEqual(orgs.map((o) => o.name).sort(), ['Infra North', 'Infra South']);

    for (const p of ['/graph/v1/system/overview', '/graph/v1/audit', '/graph/v1/sweep', '/graph/v1/sweep/posts']) {
      assert.equal((await api().get(p).set(t)).status, 403, p);
    }
    assert.equal((await api().get('/graph/v1/intelligence?industry=TRANSPORT').set(t)).status, 403);
  });

  test('industry intelligence runs every algorithm and keeps other industries aggregate-only', async () => {
    const t = await token(industryCreds);
    const x = ok(await api().get('/graph/v1/intelligence').set(t)).data;
    assert.equal(x.industry, 'INFRASTRUCTURE');
    const a = x.algorithms;
    for (const k of ['velocity', 'hotPlaces', 'demandSupply', 'recurring', 'similarCases', 'crossIndustry', 'routing', 'organisations', 'pulse']) assert.ok(k in a, k);
    assert.equal(a.velocity.reporters.length, 7);
    assert.equal(a.demandSupply.organisations, 2);
    assert.equal(a.demandSupply.affected, 3);
    assert.equal(a.demandSupply.label, 'well covered');
    assert.ok(a.recurring.some((r) => r.place === 'Anna Nagar' && r.cases === 2), 'two infra cases at one place recur');
    assert.ok(a.similarCases.some((p) => [p.a.id, p.b.id].sort().join() === [infraCase, infraCase2].sort().join()), 'pothole cases 40 km apart flagged as similar');
    const hot = a.crossIndustry.find((h) => h.place === 'Anna Nagar');
    assert.deepEqual(hot.otherIndustries, { TRANSPORT: 1 });
    assert.equal(a.routing.length, 2);
    assert.equal(a.routing[0].candidates[0].name, 'Infra North', 'service area match wins');
    assert.equal(x.general.industries.length, 9);
    assert.equal(x.general.industries.find((r) => r.industry === 'TRANSPORT').openCases, 1);
    assert.ok(x.general.thisIndustry.rank >= 1);
    const json = JSON.stringify(x);
    assert.equal(json.includes('SECRET-TRANSPORT-TEXT'), false);
    assert.equal(json.includes(transportCase), false, 'no transport case record');
    assert.equal(json.includes('Bus stop shelter'), false);
  });

  test('organisation agents cannot reach level 2 or level 1 surfaces', async () => {
    const t = await token(agentCreds);
    for (const p of ['/graph/v1/posts', '/graph/v1/entities', '/graph/v1/sweep', '/graph/v1/accountability']) {
      assert.equal((await api().get(p).set(t)).status, 403, p);
    }
    // its own field only, without other accounts' queues
    const x = ok(await api().get('/graph/v1/intelligence').set(t)).data;
    assert.equal(x.industry, 'TRANSPORT');
    assert.equal(x.scope, 'own-field');
    assert.equal('routing' in x.algorithms, false);
    assert.equal('organisations' in x.algorithms, false);
    assert.equal((await api().get('/graph/v1/intelligence?industry=HEALTH').set(t)).status, 200, 'the industry parameter is ignored for accounts');
  });

  test('industry proposals: NOTE and ROUTE within the industry only, decided by an admin', async () => {
    const t = await token(industryCreds);
    const bad = await api().post(`/graph/v1/cases/${infraCase}/recommendations`).set(t).send({ kind: 'RESPONSE', summary: 'Say hi', payload: { text: 'hi' } });
    assert.equal(bad.status, 422);
    assert.match(bad.body.error.message, /NOTE, ROUTE/);
    assert.equal((await api().post(`/graph/v1/cases/${infraCase}/recommendations`).set(t).send({ kind: 'ROUTE', summary: 'To buses', payload: { entityId: transport.entity.id } })).status, 422);
    assert.equal((await api().post(`/graph/v1/cases/${transportCase}/recommendations`).set(t).send({ kind: 'NOTE', summary: 'Watch this', payload: { text: 'y' } })).status, 403);

    const rec = ok(await api().post(`/graph/v1/cases/${infraCase}/recommendations`).set(t).send({
      kind: 'ROUTE', summary: 'Route to Infra North', payload: { entityId: infraA.entity.id }, confidence: 'HIGH',
    }), 201).data;
    assert.equal(rec.source, 'INDUSTRY');
    const detail = ok(await api().get(`/graph/v1/cases/${infraCase}`).set(t)).data;
    assert.deepEqual(detail.pendingRecommendations, [{ kind: 'ROUTE', source: 'INDUSTRY', n: 1 }]);
    // an organisation cannot approve a ROUTE
    assert.equal((await api().post(`/api/v1/verified/recommendations/${rec.id}/decide`).set(infraA.op.auth).send({ decision: 'APPROVE' })).status, 403);
    ok(await api().post(`/api/v1/admin/recommendations/${rec.id}/decide`).set(admin.auth).send({ decision: 'APPROVE' }));
    const c = await one('SELECT status, entity_id FROM cases WHERE id = $1', [infraCase]);
    assert.equal(c.status, 'ROUTED');
    assert.equal(c.entity_id, infraA.entity.id);

    const an = ok(await api().post(`/graph/v1/cases/${infraCase}/analysis`).set(t).send({ summary: 'Recurring at Anna Nagar', findings: { algorithm: 'recurring' } }), 201);
    assert.ok(an.id);
    const ev = await one(`SELECT actor_type, public FROM case_events WHERE id = $1`, [an.id]);
    assert.deepEqual(ev, { actor_type: 'INDUSTRY', public: false });
  });

  test('supreme sweeps every resource, tracks coverage, and never exposes private fields', async () => {
    const t = await token(supremeCreds);
    const m0 = ok(await api().get('/graph/v1/sweep').set(t)).data;
    assert.deepEqual(m0.resources.map((r) => r.resource), Object.keys(RESOURCES));
    assert.equal(m0.everyResourceSwept, false);
    assert.ok(m0.excluded.fields.includes('users.email'));

    const seen = {};
    for (const { resource, total } of m0.resources) {
      let cursor = '';
      seen[resource] = [];
      for (let i = 0; i < 100; i++) {
        const r = await api().get(`/graph/v1/sweep/${resource}?limit=2${cursor ? `&cursor=${cursor}` : ''}`).set(t);
        const page = ok(r);
        seen[resource].push(...page.data);
        if (page.done) break;
        cursor = page.nextCursor;
      }
      const ids = seen[resource].map((x) => x.id ?? x.case_id);
      assert.equal(new Set(ids).size, ids.length, `${resource}: no duplicates across pages`);
      assert.ok(seen[resource].length >= total, `${resource}: read ${seen[resource].length} of ${total}`);
    }
    const blob = JSON.stringify(seen);
    // an account's own id is part of its public profile; nothing else may link a person to what they reported
    const { users, ...rest } = seen;
    assert.equal(JSON.stringify(rest).includes(reporter.id), false, 'reporter identity reachable outside their own profile');
    for (const leak of ['password_hash', '"email"', '@test.local', 'reporter_id', 'reporter_device_id', 'client_secret', 'webhook_secret', 'whsec_', 'nxk_', 'public_key']) {
      assert.equal(blob.includes(leak), false, `sweep leaked ${leak}`);
    }
    assert.ok(seen.case_events.some((e) => e.public === false), 'internal timeline entries are included for Supreme');
    assert.ok(seen.agent_apps.some((a) => a.kind === 'INDUSTRY'));

    const m1 = ok(await api().get('/graph/v1/sweep').set(t)).data;
    assert.equal(m1.everyResourceSwept, true);
    assert.equal(m1.coverage, 1);
    const admView = ok(await api().get(`/api/v1/admin/supreme-apps/${(await one(`SELECT id FROM agent_apps WHERE client_id = $1`, [supremeCreds.clientId])).id}/sweep`).set(admin.auth));
    assert.equal(admView.everyResourceSwept, true);
    assert.equal((await api().get('/graph/v1/sweep/devices').set(t)).status, 404);
  });

  test('sweep hides the text of removed posts but keeps the record', async () => {
    const id = await post(reporter, 'This one gets removed REMOVED-TEXT');
    ok(await api().delete(`/api/v1/admin/posts/${id}`).set(admin.auth).send({ reason: 'test removal' }));
    const t = await token(supremeCreds);
    const rows = [];
    let cursor = '';
    for (;;) {
      const page = ok(await api().get(`/graph/v1/sweep/posts?limit=500${cursor ? `&cursor=${cursor}` : ''}`).set(t));
      rows.push(...page.data);
      if (page.done) break;
      cursor = page.nextCursor;
    }
    const removed = rows.find((r) => r.id === id);
    assert.equal(removed.removed, true);
    assert.equal(removed.content, null);
    assert.equal(JSON.stringify(rows).includes('REMOVED-TEXT'), false);
  });

  test('supreme reads the algorithms for all industries at once', async () => {
    const t = await token(supremeCreds);
    const all = ok(await api().get('/graph/v1/intelligence').set(t)).data;
    assert.equal(all.scope, 'ALL');
    assert.equal(all.industries.length, 9);
    assert.ok(all.crossIndustry.some((h) => h.place === 'Anna Nagar' && h.num_industries === 2));
    const one_ = ok(await api().get('/graph/v1/intelligence?industry=TRANSPORT').set(t)).data;
    assert.equal(one_.industry, 'TRANSPORT');
    const adm = ok(await api().get('/api/v1/admin/intelligence?industry=INFRASTRUCTURE&window=24h').set(admin.auth));
    assert.equal(adm.algorithms.velocity.reporters.length, 4);
    const ans = ok(await api().post('/api/v1/admin/supreme/query').set(admin.auth).send({ question: 'Any recurring problems in infrastructure?' }));
    assert.match(ans.answer, /Recurring places: Anna Nagar/);
  });

  test('industry webhooks carry every event tagged with the industry, and only those', async () => {
    const received = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => { received.push(JSON.parse(body)); res.writeHead(200).end(); });
    });
    await new Promise((r) => server.listen(0, r));
    try {
      const t = await token(industryCreds);
      ok(await api().put('/graph/v1/me/webhook').set(t).send({
        url: `http://127.0.0.1:${server.address().port}/hook`,
        events: ['signal.created', 'case.created', 'case.updated', 'post.created', 'feedback.received', 'recommendation.decided'],
      }));
      await q(`UPDATE webhook_deliveries SET status = 'DELIVERED' WHERE status = 'PENDING'`);
      const u = await makeUser();
      await signal(u, { category: 'INFRASTRUCTURE', title: 'Drain overflowing', place: 'Hook Street', lat: 50, lng: 50 });
      await signal(u, { category: 'HEALTH', title: 'Clinic closed', place: 'Hook Street', lat: 51, lng: 51 });
      await post(u, 'Another pothole on this road');
      await post(u, 'Metro train delayed at the station');
      for (let i = 0; i < 5; i++) await dispatchOnce();
      const kinds = received.map((e) => e.event).sort();
      assert.deepEqual(kinds, ['case.created', 'post.created', 'signal.created']);
      assert.ok(received.every((e) => (e.data.category ?? e.data.topic) === 'INFRASTRUCTURE'));
    } finally {
      server.close();
    }
  });

  test('revoking an industry app kills its tokens', async () => {
    const created = ok(await api().post('/api/v1/admin/industry-apps').set(admin.auth).send({ name: 'Temp', industry: 'HEALTH' }), 201);
    const t = await token(created.credentials);
    ok(await api().get('/graph/v1/me').set(t));
    ok(await api().patch(`/api/v1/admin/industry-apps/${created.app.id}`).set(admin.auth).send({ status: 'REVOKED', queryUrl: 'http://127.0.0.1:1/ask' }));
    assert.equal((await api().get('/graph/v1/me').set(t)).status, 401);
    assert.equal((await one('SELECT query_url FROM agent_apps WHERE id = $1', [created.app.id])).query_url, null, 'industry apps have no Ask endpoint');
  });
});
