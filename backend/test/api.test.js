import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { generateKeyPairSync, sign } from 'node:crypto';
import { api, close, makeOrg, makeUser, ok, post, resetDb, signal, uuid } from './helpers.js';
import { many, one, q } from '../src/db/pool.js';
import { dispatchOnce } from '../src/realtime/webhooks.js';
import { hmacHex } from '../src/lib/crypto.js';

before(resetDb);
after(close);

describe('system', () => {
  test('health, readiness, openapi', async () => {
    assert.equal((await api().get('/health')).body.status, 'ok');
    const ready = await api().get('/ready');
    assert.equal(ready.status, 200);
    assert.equal(ready.body.database, 'HEALTHY');
    const doc = ok(await api().get('/api/v1/openapi.json').expect(200).then((r) => ({ status: 200, body: { data: r.body } })));
    assert.equal(doc.openapi, '3.1.0');
  });

  test('unknown route → enveloped 404 with request id', async () => {
    const r = await api().get('/api/v1/nope');
    assert.equal(r.status, 404);
    assert.equal(r.body.success, false);
    assert.ok(r.body.requestId);
    assert.ok(r.get('x-request-id'));
  });
});

describe('auth', () => {
  test('register → login → refresh rotation → reuse revokes family', async () => {
    const reg = ok(await api().post('/api/v1/auth/register').send({ handle: 'Kavya_1', displayName: 'Kavya', email: 'kavya@test.local', password: 'correct-horse' }), 201);
    assert.equal(reg.user.handle, 'kavya_1');
    assert.ok(reg.accessToken && reg.refreshToken);
    assert.equal((await api().post('/api/v1/auth/register').send({ handle: 'kavya_1', displayName: 'K', email: 'x@test.local', password: 'correct-horse' })).status, 409);

    assert.equal((await api().post('/api/v1/auth/login').send({ login: 'kavya@test.local', password: 'wrong' })).status, 401);
    const login = ok(await api().post('/api/v1/auth/login').send({ login: 'KAVYA_1', password: 'correct-horse' }));

    const r1 = ok(await api().post('/api/v1/auth/refresh').send({ refreshToken: login.refreshToken }));
    assert.notEqual(r1.refreshToken, login.refreshToken);
    // replaying the old token is treated as theft: every token in the family dies
    assert.equal((await api().post('/api/v1/auth/refresh').send({ refreshToken: login.refreshToken })).status, 401);
    assert.equal((await api().post('/api/v1/auth/refresh').send({ refreshToken: r1.refreshToken })).status, 401);

    const me = ok(await api().get('/api/v1/users/me').set('authorization', `Bearer ${login.accessToken}`));
    assert.equal(me.handle ?? me.user?.handle, 'kavya_1');
    assert.equal(JSON.stringify(me).includes('password'), false);
  });

  test('protected routes reject missing / forged tokens', async () => {
    assert.equal((await api().get('/api/v1/users/me')).status, 401);
    assert.equal((await api().get('/api/v1/users/me').set('authorization', 'Bearer abc.def.ghi')).status, 401);
    const u = await makeUser();
    assert.equal((await api().get('/api/v1/admin/overview').set(u.auth)).status, 403);
    assert.equal((await api().get('/api/v1/verified/overview').set(u.auth)).status, 403);
  });

  test('device keys are pinned on first use', async () => {
    const u = await makeUser();
    const other = await makeUser();
    const k1 = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const k2 = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    ok(await api().post('/api/v1/devices').set(u.auth).send({ deviceId: 'device-pin-1', publicKey: k1 }));
    assert.equal((await api().post('/api/v1/devices').set(u.auth).send({ deviceId: 'device-pin-1', publicKey: k2 })).status, 409);
    assert.equal((await api().post('/api/v1/devices').set(other.auth).send({ deviceId: 'device-pin-1' })).status, 409);
  });
});

describe('social', () => {
  test('posting is idempotent and carries a lens reading', async () => {
    const u = await makeUser();
    const id = uuid();
    const first = await api().post('/api/v1/posts').set(u.auth).send({ id, content: 'Huge pothole on the road near the station, please fix' });
    assert.equal(first.status, 201);
    assert.equal(first.body.data.post.lens.topic, 'INFRASTRUCTURE');
    assert.equal(first.body.data.post.lens.signalSuggested, true);
    // a post is NOT a signal until the user confirms
    assert.equal(first.body.data.post.caseId, null);
    const again = await api().post('/api/v1/posts').set(u.auth).send({ id, content: 'Huge pothole on the road near the station, please fix' });
    assert.equal(again.status, 200);
    assert.equal(again.body.data.created, false);
    assert.equal((await one('SELECT count(*)::int AS n FROM posts WHERE id = $1', [id])).n, 1);
  });

  test('replies, likes, bookmarks, notifications', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const pid = await post(a, 'Lovely rain in the evening');
    await post(b, 'Agreed!', { replyTo: pid });
    ok(await api().post(`/api/v1/posts/${pid}/like`).set(b.auth));
    ok(await api().post(`/api/v1/posts/${pid}/like`).set(b.auth)); // no double count
    ok(await api().post(`/api/v1/posts/${pid}/bookmark`).set(b.auth));
    const detail = ok(await api().get(`/api/v1/posts/${pid}`).set(b.auth));
    assert.equal(detail.post.counts.likes, 1);
    assert.equal(detail.post.counts.replies, 1);
    assert.equal(detail.post.viewer.bookmarked, true);
    assert.equal(detail.replies.length, 1);
    const notes = ok(await api().get('/api/v1/notifications').set(a.auth));
    assert.ok(notes.items.some((n) => n.kind === 'REPLY'));
    assert.ok(notes.items.some((n) => n.kind === 'LIKE'));
    assert.equal(ok(await api().get('/api/v1/bookmarks').set(b.auth)).items[0].id, pid);
    assert.equal((await api().post(`/api/v1/posts/${uuid()}`).set(b.auth).send({})).status, 404);
  });

  test('feed ranks issues above engagement and paginates', async () => {
    const u = await makeUser();
    const viral = await post(u, 'Sunset tonight is beautiful');
    const fans = await Promise.all(Array.from({ length: 5 }, () => makeUser()));
    for (const f of fans) ok(await api().post(`/api/v1/posts/${viral}/like`).set(f.auth));
    const issue = await post(u, 'Bridge railing is broken and dangerous, please fix');
    await q(`UPDATE posts SET created_at = now() - interval '2 hours' WHERE id = $1`, [issue]);
    const feed = ok(await api().get('/api/v1/feed?tab=for_you'));
    const ids = feed.items.map((p) => p.id);
    assert.ok(ids.indexOf(issue) < ids.indexOf(viral), 'a serious issue outranks a liked sunset');
    const issues = ok(await api().get('/api/v1/feed?tab=issues'));
    assert.ok(issues.items.every((p) => p.lens.signalSuggested));

    for (let i = 0; i < 25; i++) await post(u, `filler ${i}`);
    const p1 = ok(await api().get('/api/v1/feed'));
    assert.ok(p1.nextCursor);
    const p2 = ok(await api().get(`/api/v1/feed?cursor=${encodeURIComponent(p1.nextCursor)}`));
    const overlap = p2.items.filter((x) => p1.items.some((y) => y.id === x.id));
    assert.equal(overlap.length, 0, 'pages never repeat');
  });

  test('blocks and followers-only visibility', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const c = await makeUser();
    const secret = await post(a, 'followers only update', { visibility: 'FOLLOWERS' });
    assert.equal((await api().get(`/api/v1/posts/${secret}`).set(b.auth)).status, 404);
    ok(await api().post(`/api/v1/users/${a.id}/follow`).set(b.auth));
    ok(await api().get(`/api/v1/posts/${secret}`).set(b.auth));
    const pub = await post(a, 'public hello');
    ok(await api().post(`/api/v1/users/${c.id}/block`).set(a.auth));
    assert.equal((await api().get(`/api/v1/posts/${pub}`).set(c.auth)).status, 404);
  });

  test('only the author (or admin) can delete', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const pid = await post(a, 'mine');
    assert.equal((await api().delete(`/api/v1/posts/${pid}`).set(b.auth)).status, 403);
    ok(await api().delete(`/api/v1/posts/${pid}`).set(a.auth));
    assert.equal((await api().get(`/api/v1/posts/${pid}`)).status, 404);
  });

  test('search escapes LIKE wildcards', async () => {
    const u = await makeUser();
    await post(u, 'discount 100% at the market');
    const r = ok(await api().get('/api/v1/search?q=%25'));
    assert.ok(r.posts.every((p) => p.content.includes('%')));
  });
});

describe('civic loop', () => {
  test('related signals cluster into one case with rising confidence', async () => {
    const reporters = await Promise.all([makeUser(), makeUser(), makeUser()]);
    const first = await signal(reporters[0], { place: 'Cluster Point', lat: 11.0, lng: 76.0 });
    assert.equal(first.created, true);
    assert.equal(first.case.confidence, 'LOW');
    const second = await signal(reporters[1], { place: 'Cluster Point', lat: 11.001, lng: 76.001 });
    assert.equal(second.caseId, first.caseId);
    const third = await signal(reporters[2], { place: 'Cluster Point', lat: 11.002, lng: 76.0 });
    assert.equal(third.case.independentReports, 3);
    assert.equal(third.case.confidence, 'MEDIUM');
    // same person reporting twice is still one voice
    const dup = await signal(reporters[2], { place: 'Cluster Point', lat: 11.0, lng: 76.0 });
    assert.equal(dup.case.independentReports, 3);
    // different category at the same spot → separate case
    const other = await signal(reporters[0], { category: 'TRANSPORT', place: 'Cluster Point', lat: 11.0, lng: 76.0 });
    assert.notEqual(other.caseId, first.caseId);
  });

  test('one signal per post; signal id is idempotent', async () => {
    const u = await makeUser();
    const pid = await post(u, 'Streetlight broken on 4th avenue, please fix');
    const sid = uuid();
    const body = { id: sid, postId: pid, category: 'INFRASTRUCTURE', title: 'Broken streetlight', place: '4th Avenue' };
    assert.equal((await api().post('/api/v1/signals').set(u.auth).send(body)).status, 201);
    assert.equal((await api().post('/api/v1/signals').set(u.auth).send(body)).status, 200);
    assert.equal((await api().post('/api/v1/signals').set(u.auth).send({ ...body, id: uuid() })).status, 409);
    const mine = ok(await api().get('/api/v1/signals/mine').set(u.auth));
    assert.equal(mine.items.length, 1);
  });

  test('full loop: route → respond → act → outcome → feedback → reopen recommendation → admin approves', async () => {
    const admin = await makeUser({ role: 'ADMIN' });
    const { entity, op } = await makeOrg('INFRASTRUCTURE', 'Loop Infra');
    const rival = await makeOrg('INFRASTRUCTURE', 'Rival Infra');
    const voices = await Promise.all([1, 2, 3, 4].map(() => makeUser()));
    let caseId;
    for (const v of voices) caseId = (await signal(v, { place: 'Loop Bridge', lat: 12.5, lng: 77.5 })).caseId;

    // public detail never leaks reporter identities
    const pub = ok(await api().get(`/api/v1/cases/${caseId}`));
    const pubJson = JSON.stringify(pub);
    for (const v of voices) assert.equal(pubJson.includes(v.id) || pubJson.includes(v.handle), false);

    // org cannot act before routing; users can never route
    assert.equal((await api().post(`/api/v1/verified/cases/${caseId}/status`).set(op.auth).send({ to: 'ACKNOWLEDGED' })).status, 422);
    assert.equal((await api().post(`/api/v1/admin/cases/${caseId}/route`).set(voices[0].auth).send({ entityId: entity.id })).status, 403);
    ok(await api().post(`/api/v1/admin/cases/${caseId}/route`).set(admin.auth).send({ entityId: entity.id }));

    // IDOR: another verified org can't touch it
    assert.equal((await api().post(`/api/v1/verified/cases/${caseId}/updates`).set(rival.op.auth).send({ kind: 'RESPONSE', text: 'not mine' })).status, 403);
    assert.equal((await api().post(`/api/v1/verified/cases/${caseId}/status`).set(rival.op.auth).send({ to: 'ACKNOWLEDGED' })).status, 403);

    ok(await api().post(`/api/v1/verified/cases/${caseId}/updates`).set(op.auth).send({ kind: 'RESPONSE', text: 'Inspection team requested.' }), 201);
    let c = ok(await api().get(`/api/v1/cases/${caseId}`)).case;
    assert.equal(c.status, 'ACKNOWLEDGED');
    assert.ok(c.firstResponseAt);

    // optimistic concurrency
    const stale = await api().post(`/api/v1/verified/cases/${caseId}/status`).set(op.auth).send({ to: 'IN_PROGRESS', expectedVersion: 1 });
    assert.equal(stale.status, 409);
    ok(await api().post(`/api/v1/verified/cases/${caseId}/status`).set(op.auth).send({ to: 'IN_PROGRESS', expectedVersion: c.version }));
    ok(await api().post(`/api/v1/verified/cases/${caseId}/updates`).set(op.auth).send({ kind: 'ACTION', text: 'Temporary planks installed.' }), 201);
    ok(await api().post(`/api/v1/verified/cases/${caseId}/status`).set(op.auth).send({ to: 'ACTION_TAKEN' }));
    // invalid jumps are rejected by the state machine
    assert.equal((await api().post(`/api/v1/verified/cases/${caseId}/status`).set(op.auth).send({ to: 'CLOSED' })).status, 422);
    ok(await api().post(`/api/v1/verified/cases/${caseId}/status`).set(op.auth).send({ to: 'RESOLVED' }));
    // valid transition, but closing is an admin decision
    assert.equal((await api().post(`/api/v1/verified/cases/${caseId}/status`).set(op.auth).send({ to: 'CLOSED' })).status, 403);

    // reporters were told and can now give feedback
    const notes = ok(await api().get('/api/v1/notifications').set(voices[0].auth));
    assert.ok(notes.items.some((n) => n.kind === 'OFFICIAL_RESPONSE'));
    assert.ok(notes.items.some((n) => n.kind === 'CASE_UPDATE'));
    const outsider = await makeUser();
    for (const v of [...voices.slice(0, 3), outsider]) {
      ok(await api().post(`/api/v1/cases/${caseId}/feedback`).set(v.auth).send({ verdict: 'NO', comment: 'still broken' }));
    }
    const last = ok(await api().post(`/api/v1/cases/${caseId}/feedback`).set(voices[3].auth).send({ verdict: 'YES' }));
    assert.equal(last.tally.no, 4);
    assert.equal(last.reopen, 'SUGGESTED', 'default policy suggests, a human decides');
    c = ok(await api().get(`/api/v1/cases/${caseId}`)).case;
    assert.equal(c.status, 'RESOLVED', 'nothing reopened automatically');

    const recs = ok(await api().get('/api/v1/admin/recommendations').set(admin.auth)).items.filter((r) => r.caseId === caseId);
    assert.equal(recs.length, 1);
    assert.equal(recs[0].kind, 'REOPEN');
    // the org cannot decide an admin-only recommendation kind
    assert.equal((await api().post(`/api/v1/verified/recommendations/${recs[0].id}/decide`).set(op.auth).send({ decision: 'APPROVE' })).status, 403);
    ok(await api().post(`/api/v1/admin/recommendations/${recs[0].id}/decide`).set(admin.auth).send({ decision: 'APPROVE', note: 'community is right' }));
    assert.equal((await api().post(`/api/v1/admin/recommendations/${recs[0].id}/decide`).set(admin.auth).send({ decision: 'APPROVE' })).status, 422);
    c = ok(await api().get(`/api/v1/cases/${caseId}`)).case;
    assert.equal(c.status, 'REOPENED');
    assert.equal(c.resolvedAt, null);

    const timeline = ok(await api().get(`/api/v1/cases/${caseId}`)).timeline.map((e) => e.kind);
    for (const k of ['CREATED', 'REPORT_ADDED', 'ROUTED', 'RESPONSE', 'ACTION', 'OUTCOME', 'FEEDBACK', 'REOPEN_SUGGESTED']) assert.ok(timeline.includes(k), `timeline has ${k}`);

    const actions = (await many('SELECT action FROM audit_log')).map((r) => r.action);
    for (const a of ['CASE_ROUTED', 'CASE_STATUS', 'RECOMMENDATION_APPROVED']) assert.ok(actions.includes(a));
  });

  test('feedback is closed until an outcome exists', async () => {
    const u = await makeUser();
    const s = await signal(u, { place: 'Nowhere Yet', lat: 20, lng: 70 });
    assert.equal((await api().post(`/api/v1/cases/${s.caseId}/feedback`).set(u.auth).send({ verdict: 'YES' })).status, 422);
  });

  test('entity application → admin verify → panel access; suspension removes it', async () => {
    const admin = await makeUser({ role: 'ADMIN' });
    const u = await makeUser();
    const e = ok(await api().post('/api/v1/entities/apply').set(u.auth).send({ name: 'River Watch', industry: 'ENVIRONMENT' }), 201);
    assert.equal(e.status, 'PENDING');
    assert.equal((await api().post('/api/v1/entities/apply').set(u.auth).send({ name: 'Again', industry: 'ENVIRONMENT' })).status, 409);
    ok(await api().post(`/api/v1/admin/entities/${e.id}/review`).set(admin.auth).send({ decision: 'VERIFY' }));
    const fresh = await one('SELECT * FROM users WHERE id = $1', [u.id]);
    assert.equal(fresh.role, 'VERIFIED');
    // stale token (role USER inside) still works: panel access is re-read from the DB
    ok(await api().get('/api/v1/verified/overview').set(u.auth));
    ok(await api().post(`/api/v1/admin/entities/${e.id}/review`).set(admin.auth).send({ decision: 'SUSPEND', note: 'test' }));
    assert.equal((await api().get('/api/v1/verified/overview').set(u.auth)).status, 403);
    assert.equal((await api().post(`/api/v1/admin/entities/${e.id}/review`).set(admin.auth).send({ decision: 'REJECT' })).status, 422);
  });

  test('transparency endpoints expose aggregates only', async () => {
    const pulse = ok(await api().get('/api/v1/insights/pulse?window=24h'));
    assert.ok(Array.isArray(pulse.series) && pulse.series.length >= 24);
    assert.match(pulse.method, /Engagement is not counted/);
    const resp = ok(await api().get('/api/v1/insights/responsiveness'));
    assert.ok('responseRate' in resp && Array.isArray(resp.unheard));
    const trends = ok(await api().get('/api/v1/trends'));
    assert.ok(Array.isArray(trends.topics));
    const all = JSON.stringify([pulse, resp, trends]);
    assert.equal(/"(author_id|reporter_id|email)"/.test(all), false);
  });
});

describe('sync (offline → online)', () => {
  test('push is idempotent, handles mesh relays, retries orphan signals, pull pages by seq', async () => {
    const maya = await makeUser();
    const tony = await makeUser();
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    ok(await api().post('/api/v1/devices').set(maya.auth).send({ deviceId: 'maya-phone-01', publicKey: spki }));

    const meshPost = { id: uuid(), content: 'Water rising at the western crossing', createdAt: Date.now() - 60_000, hopCount: 2, senderId: 'maya-phone-01', authorLabel: 'Maya' };
    meshPost.signature = sign('sha256', Buffer.from(`nexa-post-v1|${meshPost.id}|maya-phone-01|${meshPost.createdAt}|${meshPost.content}`), privateKey).toString('base64');
    const orphanSignal = { id: uuid(), postId: uuid(), category: 'ENVIRONMENT', title: 'Rising water', place: 'Western Crossing' };
    const own = { id: uuid(), content: 'Tony here, relaying for the trail group', createdAt: Date.now() };
    const tampered = { ...meshPost, id: uuid(), content: 'Tampered text' };

    const body = { deviceId: 'tony-phone-01', posts: [meshPost, own, tampered, { junk: true }], signals: [orphanSignal], actions: [{ id: 'act-00001', type: 'LIKE', postId: own.id }] };
    const r1 = ok(await api().post('/api/v1/sync/push').set(tony.auth).send(body));
    assert.deepEqual(r1.posts.map((p) => p.status), ['ACCEPTED', 'ACCEPTED', 'REJECTED', 'REJECTED']);
    assert.equal(r1.signals[0].status, 'RETRY');
    assert.equal(r1.actions[0].status, 'ACCEPTED');

    const relayed = await one('SELECT * FROM posts WHERE id = $1', [meshPost.id]);
    assert.equal(relayed.via_mesh, true);
    assert.equal(relayed.hop_count, 2);
    assert.equal(relayed.author_id, maya.id, 'relayed post is credited to its real author, not the gateway');
    assert.equal(relayed.relayed_by, 'tony-phone-01');
    assert.equal(relayed.signature_state, 'VALID');
    assert.ok(new Date(relayed.created_at).getTime() <= Date.now());

    const r2 = ok(await api().post('/api/v1/sync/push').set(tony.auth).send({ deviceId: 'tony-phone-01', posts: [meshPost, own] }));
    assert.deepEqual(r2.posts.map((p) => p.status), ['DUPLICATE', 'DUPLICATE']);

    // the parent arrives later → the retried signal now attaches
    const lateSignal = { ...orphanSignal, postId: meshPost.id };
    const r3 = ok(await api().post('/api/v1/sync/push').set(tony.auth).send({ deviceId: 'tony-phone-01', signals: [lateSignal] }));
    assert.equal(r3.signals[0].status, 'ACCEPTED');
    assert.ok(r3.signals[0].caseId);

    const pull = ok(await api().get('/api/v1/sync/pull?since=0').set(tony.auth));
    assert.ok(pull.items.some((p) => p.id === meshPost.id && p.viaMesh));
    const next = ok(await api().get(`/api/v1/sync/pull?since=${pull.nextCursor}`).set(tony.auth));
    assert.equal(next.items.length, 0);
    const mesh = ok(await api().get('/api/v1/feed?tab=mesh'));
    assert.ok(mesh.items.some((p) => p.id === meshPost.id));
  });

  test('future timestamps are clamped', async () => {
    const u = await makeUser();
    const id = uuid();
    ok(await api().post('/api/v1/sync/push').set(u.auth).send({ deviceId: 'clock-skew-1', posts: [{ id, content: 'from the future', createdAt: Date.now() + 86400_000 * 365 }] }));
    const p = await one('SELECT created_at FROM posts WHERE id = $1', [id]);
    assert.ok(new Date(p.created_at).getTime() <= Date.now() + 1000);
  });
});

describe('Agent Connect (Graph API)', () => {
  let org; let rival; let admin; let agentCreds; let supremeCreds; let myCase; let rivalCase;
  const token = async (c, scope) => {
    const r = await api().post('/oauth/token').type('form').send({ grant_type: 'client_credentials', client_id: c.clientId, client_secret: c.clientSecret, ...(scope ? { scope } : {}) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { authorization: `Bearer ${r.body.access_token}`, scope: r.body.scope };
  };

  before(async () => {
    admin = await makeUser({ role: 'ADMIN' });
    org = await makeOrg('TRANSPORT', 'Agent Transport');
    rival = await makeOrg('TRANSPORT', 'Agent Rival');
    const reporter = await makeUser();
    myCase = (await signal(reporter, { category: 'TRANSPORT', place: 'Depot A', lat: 30, lng: 70 })).caseId;
    rivalCase = (await signal(reporter, { category: 'TRANSPORT', place: 'Depot B', lat: 31, lng: 71 })).caseId;
    ok(await api().post(`/api/v1/admin/cases/${myCase}/route`).set(admin.auth).send({ entityId: org.entity.id }));
    ok(await api().post(`/api/v1/admin/cases/${rivalCase}/route`).set(admin.auth).send({ entityId: rival.entity.id }));
    agentCreds = ok(await api().post('/api/v1/verified/agent-apps').set(org.op.auth).send({ name: 'Route AI' }), 201).credentials;
    supremeCreds = ok(await api().post('/api/v1/admin/supreme-apps').set(admin.auth).send({ name: 'Supreme' }), 201).credentials;
  });

  test('credentials are shown once and only hashes are stored', async () => {
    const row = await one('SELECT client_secret_hash FROM agent_apps WHERE client_id = $1', [agentCreds.clientId]);
    assert.notEqual(row.client_secret_hash, agentCreds.clientSecret);
    const list = ok(await api().get('/api/v1/verified/agent-apps').set(org.op.auth));
    assert.equal(JSON.stringify(list).includes(agentCreds.clientSecret), false);
    assert.equal((await api().post('/oauth/token').type('form').send({ grant_type: 'client_credentials', client_id: agentCreds.clientId, client_secret: 'nxk_wrong-secret' })).status, 401);
  });

  test('org agent sees only its own cases and cannot use Supreme endpoints', async () => {
    const t = await token(agentCreds);
    const me = ok(await api().get('/graph/v1/me').set(t));
    assert.equal(me.entity.id, org.entity.id);
    const cases = ok(await api().get('/graph/v1/cases').set(t)).data;
    assert.ok(cases.every((c) => c.entity?.id === org.entity.id));
    assert.ok(cases.some((c) => c.id === myCase));
    assert.equal((await api().get(`/graph/v1/cases/${rivalCase}`).set(t)).status, 403);
    for (const p of ['/graph/v1/posts', '/graph/v1/entities', '/graph/v1/system/overview', '/graph/v1/audit']) {
      assert.equal((await api().get(p).set(t)).status, 403, p);
    }
    const detail = ok(await api().get(`/graph/v1/cases/${myCase}`).set(t)).data;
    assert.equal(/reporter_id|reporter_device_id|email/.test(JSON.stringify(detail)), false, 'no reporter identities for agents');
    const signals = ok(await api().get('/graph/v1/signals').set(t)).data;
    assert.ok(signals.every((s) => s.category === 'TRANSPORT'));
  });

  test('scopes are enforced and can be narrowed at token time', async () => {
    const t = await token(agentCreds, 'cases:read');
    assert.equal(t.scope, 'cases:read');
    ok(await api().get('/graph/v1/cases').set(t));
    assert.equal((await api().get('/graph/v1/insights/pulse').set(t)).status, 403);
    assert.equal((await api().post(`/graph/v1/cases/${myCase}/analysis`).set(t).send({ summary: 'nope' })).status, 403);
    const escalate = await token(agentCreds, 'cases:read audit:read');
    assert.equal(escalate.scope, 'cases:read', 'cannot request scopes the app was never granted');
  });

  test('AI recommends, a human approves, then the system executes', async () => {
    const t = await token(agentCreds);
    ok(await api().post(`/graph/v1/cases/${myCase}/analysis`).set(t).send({ summary: 'Three riders report the route blocked.', confidence: 'MEDIUM', model: 'test' }), 201);
    // agents cannot propose admin-only actions
    assert.equal((await api().post(`/graph/v1/cases/${myCase}/recommendations`).set(t).send({ kind: 'ROUTE', summary: 'move it', payload: { entityId: rival.entity.id } })).status, 422);
    assert.equal((await api().post(`/graph/v1/cases/${myCase}/recommendations`).set(t).send({ kind: 'RESPONSE', summary: 'missing text' })).status, 422);
    const rec = ok(await api().post(`/graph/v1/cases/${myCase}/recommendations`).set(t).send({ kind: 'RESPONSE', summary: 'Publish a disruption notice', payload: { text: 'Route diverted while we verify.' } }), 201);
    assert.equal(rec.data.status, 'PENDING');

    let pub = ok(await api().get(`/api/v1/cases/${myCase}`));
    assert.equal(pub.timeline.some((e) => e.kind === 'RESPONSE'), false, 'nothing executed before approval');
    assert.equal(pub.timeline.some((e) => e.kind === 'AI_ANALYSIS'), false, 'AI analysis is internal');

    // the rival org cannot decide it
    assert.equal((await api().post(`/api/v1/verified/recommendations/${rec.data.id}/decide`).set(rival.op.auth).send({ decision: 'APPROVE' })).status, 403);
    ok(await api().post(`/api/v1/verified/recommendations/${rec.data.id}/decide`).set(org.op.auth).send({ decision: 'APPROVE', editedText: 'Route 17 is diverted while our team verifies the flooding.' }));
    pub = ok(await api().get(`/api/v1/cases/${myCase}`));
    const resp = pub.timeline.find((e) => e.kind === 'RESPONSE');
    assert.equal(resp.message, 'Route 17 is diverted while our team verifies the flooding.', 'human edit wins');
    assert.equal(pub.case.status, 'ACKNOWLEDGED');
    const mine = ok(await api().get('/graph/v1/recommendations').set(t)).data;
    assert.equal(mine[0].status, 'APPROVED');
  });

  test('Supreme reads system-wide and can propose routing', async () => {
    const t = await token(supremeCreds);
    ok(await api().get(`/graph/v1/cases/${rivalCase}`).set(t));
    const posts = ok(await api().get('/graph/v1/posts').set(t));
    assert.ok(Array.isArray(posts.data));
    assert.equal(/author_device_id|email|password/.test(JSON.stringify(posts)), false);
    ok(await api().get('/graph/v1/system/overview').set(t));
    ok(await api().get('/graph/v1/audit').set(t));
    const rec = ok(await api().post(`/graph/v1/cases/${rivalCase}/recommendations`).set(t).send({ kind: 'NOTE', summary: 'Watch for a regional pattern', payload: { text: 'Two depots flooded within 24h.' } }), 201);
    assert.equal(rec.data.source, 'SUPREME');
  });

  test('suspending the org pauses its agent', async () => {
    const extra = await makeOrg('HEALTH', 'Paused Health');
    const creds = ok(await api().post('/api/v1/verified/agent-apps').set(extra.op.auth).send({ name: 'Clinic AI' }), 201).credentials;
    const t = await token(creds);
    ok(await api().post(`/api/v1/admin/entities/${extra.entity.id}/review`).set(admin.auth).send({ decision: 'SUSPEND', note: 'test' }));
    assert.equal((await api().get('/graph/v1/me').set(t)).status, 401);
    assert.equal((await api().post('/oauth/token').type('form').send({ grant_type: 'client_credentials', client_id: creds.clientId, client_secret: creds.clientSecret })).status, 401);
  });

  test('revocation is final and cancels queued deliveries', async () => {
    const extra = await makeOrg('GOVERNANCE', 'Revoked Civic Desk');
    const created = ok(await api().post('/api/v1/verified/agent-apps').set(extra.op.auth).send({ name: 'Civic AI' }), 201);
    const id = created.app.id;
    ok(await api().patch(`/api/v1/verified/agent-apps/${id}`).set(extra.op.auth).send({ webhookUrl: 'http://127.0.0.1:9/hook', webhookEvents: ['signal.created'] }));
    const reporter = await makeUser();
    await signal(reporter, { category: 'GOVERNANCE', place: 'Ward Office 4', lat: 50, lng: 50 });
    assert.ok(await one(`SELECT 1 FROM webhook_deliveries WHERE app_id = $1 AND status = 'PENDING'`, [id]));
    ok(await api().patch(`/api/v1/verified/agent-apps/${id}`).set(extra.op.auth).send({ status: 'REVOKED' }));
    assert.equal((await one(`SELECT count(*)::int AS n FROM webhook_deliveries WHERE app_id = $1 AND status = 'PENDING'`, [id])).n, 0);
    assert.equal((await api().patch(`/api/v1/verified/agent-apps/${id}`).set(extra.op.auth).send({ status: 'ACTIVE' })).status, 422);
  });

  test('rotating the secret kills old tokens', async () => {
    const app = ok(await api().get('/api/v1/verified/agent-apps').set(org.op.auth)).items[0];
    const t = await token(agentCreds);
    const rotated = ok(await api().post(`/api/v1/verified/agent-apps/${app.id}/rotate`).set(org.op.auth));
    assert.equal((await api().get('/graph/v1/me').set(t)).status, 401);
    agentCreds = { clientId: rotated.clientId, clientSecret: rotated.clientSecret };
    ok(await api().get('/graph/v1/me').set(await token(agentCreds)));
  });

  test('webhooks: signed, scoped, retried, then dead-lettered', async () => {
    const received = [];
    let fail = false;
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        received.push({ headers: req.headers, body });
        res.writeHead(fail ? 500 : 200).end();
      });
    });
    await new Promise((r) => server.listen(0, r));
    const url = `http://127.0.0.1:${server.address().port}/hook`;
    try {
      const t = await token(agentCreds);
      const hook = ok(await api().put('/graph/v1/me/webhook').set(t).send({ url, events: ['case.updated', 'case.routed', 'signal.created'] }));
      assert.equal(hook.data?.webhookUrl ?? hook.webhookUrl, url);
      await q("UPDATE webhook_deliveries SET status = 'DELIVERED' WHERE status = 'PENDING'");

      const reporter = await makeUser();
      const s = await signal(reporter, { category: 'TRANSPORT', place: 'Webhook Depot', lat: 40, lng: 60 });
      const hr = await signal(reporter, { category: 'HEALTH', place: 'Other Industry', lat: 41, lng: 61 });
      assert.ok(hr.caseId);
      await dispatchOnce();
      assert.equal(received.length, 1, 'only in-industry signal.created reaches the org agent');
      const evt = JSON.parse(received[0].body);
      assert.equal(evt.event, 'signal.created');
      assert.equal(evt.data.case_id, s.caseId);
      assert.equal(JSON.stringify(evt).includes(reporter.id), false);
      const secret = (await one('SELECT webhook_secret FROM agent_apps WHERE client_id = $1', [agentCreds.clientId])).webhook_secret;
      assert.equal(received[0].headers['x-nexa-signature-256'], `sha256=${hmacHex(secret, received[0].body)}`);

      fail = true;
      ok(await api().post(`/api/v1/admin/cases/${s.caseId}/route`).set(admin.auth).send({ entityId: org.entity.id }));
      await dispatchOnce();
      const d = await one(`SELECT * FROM webhook_deliveries WHERE status = 'PENDING' ORDER BY id DESC LIMIT 1`);
      assert.equal(d.attempts, 1);
      assert.match(d.last_error, /HTTP 500/);
      await q(`UPDATE webhook_deliveries SET attempts = 8, next_attempt_at = now() WHERE status = 'PENDING'`);
      await dispatchOnce();
      const dead = await many(`SELECT d.id FROM webhook_deliveries d JOIN agent_apps a ON a.id = d.app_id
        WHERE d.status = 'DEAD' AND a.client_id = $1`, [agentCreds.clientId]);
      assert.ok(dead.length >= 1);

      fail = false;
      ok(await api().post(`/api/v1/verified/deliveries/${dead[0].id}/retry`).set(org.op.auth));
      assert.equal((await api().post(`/api/v1/verified/deliveries/${dead[0].id}/retry`).set(rival.op.auth)).status, 404);
      await dispatchOnce();
      assert.equal((await one('SELECT status FROM webhook_deliveries WHERE id = $1', [dead[0].id])).status, 'DELIVERED');
    } finally {
      server.close();
    }
  });
});

describe('admin + Supreme console', () => {
  test('overview and grounded Supreme answers', async () => {
    const admin = await makeUser({ role: 'ADMIN' });
    const o = ok(await api().get('/api/v1/admin/overview').set(admin.auth));
    assert.ok(o.counts.users > 0);
    assert.ok(o.system);
    const a = ok(await api().post('/api/v1/admin/supreme/query').set(admin.auth).send({ question: 'What is unresolved and unheard?' }));
    assert.ok(a.answer);
    assert.ok(Array.isArray(a.sources));
    assert.ok(a.confidence);
    const h = ok(await api().get('/api/v1/admin/health').set(admin.auth));
    assert.ok(h);
  });

  test('audit log is append-only at the database level', async () => {
    await assert.rejects(q('UPDATE audit_log SET action = $1', ['tampered']), /append-only/);
    await assert.rejects(q('DELETE FROM audit_log'), /append-only/);
  });

  test('moderation removal requires a reason and is audited', async () => {
    const admin = await makeUser({ role: 'ADMIN' });
    const u = await makeUser();
    const pid = await post(u, 'spam spam spam');
    assert.equal((await api().delete(`/api/v1/admin/posts/${pid}`).set(admin.auth).send({})).status, 422);
    ok(await api().delete(`/api/v1/admin/posts/${pid}`).set(admin.auth).send({ reason: 'spam' }));
    assert.ok(await one(`SELECT 1 FROM audit_log WHERE action = 'POST_REMOVED' AND target = $1`, [pid]));
  });
});

describe('media', () => {
  test('rejects non-images and strips JPEG metadata', async () => {
    const u = await makeUser();
    const bad = await api().post('/api/v1/media').set(u.auth).attach('file', Buffer.from('<?php echo 1; ?>'), { filename: 'x.jpg', contentType: 'image/jpeg' });
    assert.ok([400, 415, 422].includes(bad.status), `got ${bad.status}`);
    const exif = Buffer.from('Exif\0\0GPS-SECRET-LOCATION');
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([0, exif.length + 2]), exif]);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, Buffer.from([0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0xff, 0xd9])]);
    const r = ok(await api().post('/api/v1/media').set(u.auth).attach('file', jpeg, { filename: 'photo.jpg', contentType: 'image/jpeg' }), 201);
    const url = r.url ?? r.mediaUrl;
    assert.ok(url);
    const file = await api().get(new URL(url, 'http://x').pathname);
    assert.equal(file.status, 200);
    assert.equal(file.body.includes(Buffer.from('GPS-SECRET')), false);
  });
});
