// Data collection explorer, problem matching, the Industry portal page, admin closing.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, close, makeOrg, makeUser, ok, post, resetDb, signal } from './helpers.js';
import { one } from '../src/db/pool.js';
import { toCsv } from '../src/intelligence/data.js';

before(resetDb);
after(close);

describe('data, matching, portal', () => {
  let admin; let roads; let a; let b;
  before(async () => {
    admin = await makeUser({ role: 'ADMIN' });
    roads = await makeOrg('INFRASTRUCTURE', 'Roads Office');
    await makeOrg('TRANSPORT', 'Bus Co');
    a = await makeUser(); b = await makeUser();
    await post(a, 'Pothole near the market again, please fix the road');
    await post(b, 'Huge pothole on the market road, dangerous for scooters');
    await post(b, 'Lovely sunset at the beach today');
    await post(a, '@roadsoffice the drain near the school is blocked');
    await signal(a, { title: 'Pothole near market', place: 'Market', lat: 12, lng: 80 });
    await signal(b, { title: 'Pothole near market', place: 'Market', lat: 12.001, lng: 80 });
    await signal(a, { category: 'HEALTH', title: 'Clinic closed', place: 'Hill', lat: 20, lng: 70 });
  });

  test('explorer counts people once, never likes, and names nobody', async () => {
    const d = ok(await api().get('/api/v1/admin/data?days=7').set(admin.auth));
    assert.equal(d.totals.people, 2);
    assert.equal(d.totals.posts, 4);
    assert.equal(d.totals.reports, 3);
    assert.equal(d.totals.reporters, 2);
    assert.equal(d.totals.cases, 2);
    assert.equal(d.totals.tags, 1);
    assert.equal(d.daily.length, 7);
    assert.equal(d.hourly.length, 24);
    assert.ok(d.keywords.some((k) => k.word === 'pothole'), JSON.stringify(d.keywords));
    assert.equal(d.keywords.some((k) => ['the', 'near', 'please'].includes(k.word)), false, 'stop words are dropped');
    assert.ok(d.byIndustry.some((r) => r.industry === 'INFRASTRUCTURE'));
    const blob = JSON.stringify(d);
    for (const u of [a, b]) { assert.equal(blob.includes(u.id), false); assert.equal(blob.includes(u.handle), false); }

    const infra = ok(await api().get('/api/v1/admin/data?days=7&industry=INFRASTRUCTURE').set(admin.auth));
    assert.equal(infra.totals.reports, 2);
    const csv = await api().get('/api/v1/admin/data?days=7&format=csv&table=daily').set(admin.auth);
    assert.equal(csv.status, 200);
    assert.match(csv.headers['content-type'], /text\/csv/);
    assert.equal(csv.text.split('\n').length, 8);
    assert.throws(() => toCsv({}, 'users'), /table must be one of/);
    const citizen = await makeUser();
    assert.equal((await api().get('/api/v1/admin/data').set(citizen.auth)).status, 403);
  });

  test('an account sees its field, its area and its tags only', async () => {
    const d = ok(await api().get('/api/v1/verified/data?days=7').set(roads.op.auth));
    assert.equal(d.totals.reports, 2, 'infrastructure reports only');
    assert.equal(d.totals.tags, 1);
    assert.ok(d.totals.posts >= 3);
    assert.equal(d.byIndustry.every((r) => r.industry === 'INFRASTRUCTURE'), true);
  });

  test('matching shows candidates for unmatched problems and who took the matched ones', async () => {
    const m = ok(await api().get('/api/v1/admin/matching').set(admin.auth));
    assert.equal(m.kpi.open, 2);
    assert.equal(m.kpi.matched, 0);
    const pothole = m.problems.find((p) => p.industry === 'INFRASTRUCTURE');
    assert.equal(pothole.matched, false);
    assert.equal(pothole.candidates[0].name, 'Roads Office');
    assert.ok(pothole.candidates[0].why.length);
    assert.deepEqual(m.unserved.map((u) => u.industry), ['HEALTH']);
    ok(await api().post(`/api/v1/admin/cases/${pothole.id}/route`).set(admin.auth).send({ entityId: roads.entity.id }));
    const after = ok(await api().get('/api/v1/admin/matching?status=matched').set(admin.auth));
    assert.equal(after.problems.length, 1);
    assert.equal(after.problems[0].account.name, 'Roads Office');
    assert.equal(after.kpi.matchedShare, 0.5);
    // an admin can close any open problem (duplicate, spam, test)
    ok(await api().post(`/api/v1/admin/cases/${pothole.id}/status`).set(admin.auth).send({ to: 'CLOSED', message: 'test' }));
    assert.equal((await one('SELECT status FROM cases WHERE id = $1', [pothole.id])).status, 'CLOSED');
    assert.equal((await api().post(`/api/v1/verified/cases/${pothole.id}/status`).set(roads.op.auth).send({ to: 'CLOSED' })).status >= 400, true);
  });

  test('the Industry portal page is served with the same API', async () => {
    const r = await api().get('/industry/');
    assert.equal(r.status, 200);
    assert.match(r.text, /industry\.js/);
    assert.match(r.headers['content-security-policy'], /default-src 'self'/);
    const home = await api().get('/');
    assert.equal(home.headers.location, '/console/');
  });
});
