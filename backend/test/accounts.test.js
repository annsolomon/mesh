// Accounts (companies, NGOs, offices, representatives) with an Industry AI, and Supreme's accountability loop.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, close, makeOrg, makeUser, ok, post, resetDb, signal } from './helpers.js';
import { many, one, q } from '../src/db/pool.js';
import { extractTags, reviewMetrics } from '../src/services/accountability.js';

before(resetDb);
after(close);

const token = async (c) => {
  const r = await api().post('/oauth/token').type('form').send({ grant_type: 'client_credentials', client_id: c.clientId, client_secret: c.clientSecret });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { authorization: `Bearer ${r.body.access_token}` };
};

describe('pure rules', () => {
  test('tags are read from text', () => {
    assert.deepEqual(extractTags('Hey @CityRoads and @city_roads, see @x and mail a@b.com @cityroads'), ['cityroads', 'city_roads']);
  });
  test('the review uses the same rules for every account', () => {
    const base = { cases_received: 4, cases_answered: 4, open_now: 1, tags_received: 2, tags_answered: 2, unanswered_now: 0, fixes_disputed_by_people: 0,
      cases_reopened: 0, audit_fail_open: 0, audit_warn_open: 0, median_hours_to_respond: 3, fixes_confirmed_by_people: 2, survey_answers: 5 };
    const good = reviewMetrics(base);
    assert.equal(good.status, 'on_track');
    assert.ok(good.strengths.length >= 3);
    const bad = reviewMetrics({ ...base, unanswered_now: 4, fixes_disputed_by_people: 3 });
    assert.equal(bad.status, 'failing');
    assert.ok(bad.asks.length >= 2);
    assert.equal(reviewMetrics({ ...base, cases_received: 0, open_now: 0, tags_received: 1 }).status, 'quiet');
  });
});

describe('accounts and accountability', () => {
  let admin; let rep; let roads; let health; let citizen; let neighbour; let aiCreds; let supremeCreds;

  before(async () => {
    admin = await makeUser({ role: 'ADMIN' });
    roads = await makeOrg('INFRASTRUCTURE', 'City Roads Division');
    health = await makeOrg('HEALTH', 'Public Health Office');
    citizen = await makeUser();
    neighbour = await makeUser();
    aiCreds = ok(await api().post('/api/v1/verified/agent-apps').set(roads.op.auth).send({ name: 'Roads Industry AI' }), 201).credentials;
    supremeCreds = ok(await api().post('/api/v1/admin/supreme-apps').set(admin.auth).send({ name: 'Supreme' }), 201).credentials;
  });

  test('every account gets a unique tag handle; applicants choose a type', async () => {
    const e = await one(`SELECT handle FROM entities WHERE id = $1`, [roads.entity.id]);
    assert.equal(e.handle, 'cityroadsdivision');
    const applicant = await makeUser();
    const app = ok(await api().post('/api/v1/entities/apply').set(applicant.auth).send({
      name: 'Ward 12 Councillor', industry: 'GOVERNANCE', kind: 'REPRESENTATIVE', handle: 'ward12', serviceArea: 'Ward 12',
    }), 201);
    assert.equal(app.kind, 'REPRESENTATIVE');
    assert.equal(app.handle, 'ward12');
    rep = app;
    const taken = await makeUser();
    assert.equal((await api().post('/api/v1/entities/apply').set(taken.auth).send({ name: 'Xyz Clinic', industry: 'HEALTH', handle: citizen.handle })).status, 409);
    assert.equal((await api().post('/api/v1/entities/apply').set(taken.auth).send({ name: 'Xyz Clinic', industry: 'HEALTH', kind: 'CULT' })).status, 422);
    const auto = await makeOrg('HEALTH', 'City Roads Division');
    assert.equal((await one(`SELECT handle FROM entities WHERE id = $1`, [auto.entity.id])).handle, 'cityroadsdivision2');
  });

  test('a tag reaches the account, its AI drafts the reply, the account approves it', async () => {
    const postId = await post(citizen, 'Pothole outside the school again, @cityroadsdivision please fix it');
    const m = await one(`SELECT * FROM post_mentions WHERE post_id = $1`, [postId]);
    assert.equal(m.entity_id, roads.entity.id);
    const n = await one(`SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND kind = 'MENTION'`, [roads.op.id]);
    assert.equal(n.n, 1);

    const t = await token(aiCreds);
    const tags = ok(await api().get('/graph/v1/mentions').set(t)).data;
    assert.equal(tags[0].post_id, postId);
    const feed = ok(await api().get('/graph/v1/feed').set(t)).data;
    assert.ok(feed.some((p) => p.id === postId && p.tags_you));

    const rec = ok(await api().post(`/graph/v1/posts/${postId}/replies`).set(t).send({ text: 'Thanks, a crew will check it today.' }), 201).data;
    assert.equal(rec.kind, 'REPLY');
    assert.equal(rec.status, 'PENDING');
    const queue = ok(await api().get('/api/v1/verified/recommendations').set(roads.op.auth)).items;
    assert.ok(queue.some((r) => r.id === rec.id && r.postExcerpt.includes('Pothole')));
    ok(await api().post(`/api/v1/verified/recommendations/${rec.id}/decide`).set(roads.op.auth)
      .send({ decision: 'APPROVE', editedText: 'Thanks — our crew will check it by 5 pm today.' }));

    const reply = await one(`SELECT * FROM posts WHERE reply_to = $1`, [postId]);
    assert.equal(reply.entity_id, roads.entity.id);
    assert.equal(reply.ai_drafted, false, 'a person rewrote it');
    assert.match(reply.content, /by 5 pm/);
    const shown = ok(await api().get(`/api/v1/posts/${reply.id}`));
    const shownPost = shown.post ?? shown;
    assert.equal(shownPost.author.name, 'City Roads Division');
    assert.equal(shownPost.author.account.id, roads.entity.id);
    assert.ok((await one(`SELECT answered_at FROM post_mentions WHERE post_id = $1`, [postId])).answered_at);
    assert.ok(await one(`SELECT 1 AS x FROM notifications WHERE user_id = $1 AND kind = 'ACCOUNT_REPLY'`, [citizen.id]));
    // an account's own reply that repeats its handle is not a new tag
    const again = ok(await api().post(`/api/v1/verified/posts/${postId}/reply`).set(roads.op.auth).send({ text: 'Update from @cityroadsdivision: crew on site.' }), 201);
    assert.equal((await one(`SELECT count(*)::int AS n FROM post_mentions WHERE post_id = $1`, [again.id])).n, 0);
  });

  test('autopublish lets the account\'s AI reply on its own, labelled', async () => {
    ok(await api().patch('/api/v1/verified/settings').set(roads.op.auth).send({ aiAutopublish: true }));
    const postId = await post(neighbour, '@cityroadsdivision the streetlight near the market is broken');
    const t = await token(aiCreds);
    const out = await api().post(`/graph/v1/posts/${postId}/replies`).set(t).send({ text: 'Logged — an electrician is assigned.' });
    assert.equal(out.status, 201);
    assert.equal(out.body.data.data.status, 'APPROVED');
    const reply = await one(`SELECT * FROM posts WHERE reply_to = $1`, [postId]);
    assert.equal(reply.ai_drafted, true);
    assert.equal(ok(await api().get(`/api/v1/posts/${reply.id}`)).post?.author?.aiDrafted ?? ok(await api().get(`/api/v1/posts/${reply.id}`)).author.aiDrafted, true);
    ok(await api().patch('/api/v1/verified/settings').set(roads.op.auth).send({ aiAutopublish: false }));
    // an account cannot reply through its AI to posts outside its field that don't tag it
    const other = await post(neighbour, 'Dengue fever cases rising near the lake');
    assert.equal((await api().post(`/graph/v1/posts/${other}/replies`).set(t).send({ text: 'hello there' })).status, 403);
  });

  let caseId; let surveyId;
  test('surveys: the AI proposes, the account approves, each reporter answers once', async () => {
    caseId = (await signal(citizen, { title: 'Road caved in', place: 'Anna Nagar', lat: 30, lng: 30 })).caseId;
    await signal(neighbour, { title: 'Road caved in', place: 'Anna Nagar', lat: 30.001, lng: 30 });
    ok(await api().post(`/api/v1/admin/cases/${caseId}/route`).set(admin.auth).send({ entityId: roads.entity.id }));
    const t = await token(aiCreds);
    const survey = {
      title: 'How is the road affecting you?', audience: { caseId },
      questions: [
        { type: 'CHOICE', text: 'How often do you use this road?', options: ['Daily', 'Weekly', 'Rarely'] },
        { type: 'RATING', text: 'How dangerous is it (1–5)?' },
        { type: 'TEXT', text: 'Anything else we should know?' },
      ],
    };
    // not its own case → refused
    const otherCase = (await signal(neighbour, { category: 'HEALTH', title: 'Clinic closed', place: 'X', lat: 40, lng: 40 })).caseId;
    ok(await api().post(`/api/v1/admin/cases/${otherCase}/route`).set(admin.auth).send({ entityId: health.entity.id }));
    assert.equal((await api().post('/graph/v1/surveys').set(t).send({ ...survey, audience: { caseId: otherCase } })).status, 403);

    const rec = ok(await api().post('/graph/v1/surveys').set(t).send(survey), 201).data;
    assert.equal(rec.kind, 'SURVEY');
    assert.equal((await api().get('/api/v1/surveys').set(citizen.auth)).body.data.items.length, 0, 'nothing runs before approval');
    ok(await api().post(`/api/v1/verified/recommendations/${rec.id}/decide`).set(roads.op.auth).send({ decision: 'APPROVE' }));

    const mine = ok(await api().get('/api/v1/surveys').set(citizen.auth)).items;
    assert.equal(mine.length, 1);
    surveyId = mine[0].id;
    assert.equal(mine[0].entity.name, 'City Roads Division');
    const outsider = await makeUser();
    assert.equal(ok(await api().get('/api/v1/surveys').set(outsider.auth)).items.length, 0, 'only the people on that case');
    assert.equal((await api().post(`/api/v1/surveys/${surveyId}/responses`).set(outsider.auth).send({ answers: { q1: 'Daily' } })).status, 403);

    const [q1, q2, q3] = mine[0].questions.map((x) => x.id);
    assert.equal((await api().post(`/api/v1/surveys/${surveyId}/responses`).set(citizen.auth).send({ answers: { [q1]: 'Hourly' } })).status, 400);
    assert.equal((await api().post(`/api/v1/surveys/${surveyId}/responses`).set(citizen.auth).send({ answers: { [q2]: 9 } })).status, 400);
    ok(await api().post(`/api/v1/surveys/${surveyId}/responses`).set(citizen.auth).send({ answers: { [q1]: 'Daily', [q2]: 5, [q3]: 'A scooter fell yesterday' } }), 201);
    assert.equal((await api().post(`/api/v1/surveys/${surveyId}/responses`).set(citizen.auth).send({ answers: { [q1]: 'Weekly' } })).status, 409, 'once per person');
    ok(await api().post(`/api/v1/surveys/${surveyId}/responses`).set(neighbour.auth).send({ answers: { [q1]: 'Daily', [q2]: 4 } }), 201);
    assert.ok(ok(await api().get('/api/v1/surveys').set(citizen.auth)).items[0].answered);

    const res = ok(await api().get(`/api/v1/verified/surveys/${surveyId}`).set(roads.op.auth));
    assert.equal(res.responses, 2);
    assert.deepEqual(res.results[0].counts, { Daily: 2, Weekly: 0, Rarely: 0 });
    assert.equal(res.results[1].average, 4.5);
    assert.deepEqual(res.results[2].latest, ['A scooter fell yesterday']);
    assert.equal(JSON.stringify(res).includes(citizen.id), false, 'answers are never tied to people');
    assert.equal((await api().get(`/api/v1/verified/surveys/${surveyId}`).set(health.op.auth)).status, 403);
    const viaAi = ok(await api().get(`/graph/v1/surveys/${surveyId}/results`).set(t)).data;
    assert.equal(viaAi.responses, 2);
  });

  test('progress report: numbers from NEXA, narrative from the account, review by Supreme', async () => {
    ok(await api().post(`/api/v1/verified/cases/${caseId}/updates`).set(roads.op.auth).send({ kind: 'RESPONSE', text: 'Crew assigned, barricades up.' }), 201);
    const t = await token(aiCreds);
    const r = ok(await api().post('/graph/v1/reports').set(t).send({ days: 7, narrative: 'We answered every tag and case this week.' }), 201).data;
    assert.equal(r.metrics.cases_received, 1);
    assert.equal(r.metrics.cases_answered, 1);
    assert.equal(r.metrics.tags_received, 2);
    assert.equal(r.metrics.tags_answered, 2);
    assert.equal(r.metrics.surveys_started, 1);
    assert.equal(r.metrics.survey_answers, 2);
    assert.ok(['on_track', 'needs_attention', 'failing', 'quiet'].includes(r.review.status));

    const st = await token(supremeCreds);
    assert.equal((await api().post(`/graph/v1/reports/${r.id}/review`).set(t).send({ status: 'on_track' })).status, 403, 'accounts cannot review themselves');
    ok(await api().post(`/graph/v1/reports/${r.id}/review`).set(st).send({ status: 'on_track', score: 88, strengths: ['Fast replies'], asks: ['Close the survey loop'] }));
    const mine = ok(await api().get('/api/v1/verified/reports').set(roads.op.auth)).items;
    assert.equal(mine[0].reviewSource, 'SUPREME');
    assert.equal(mine[0].review.score, 88);
    assert.ok(await one(`SELECT 1 AS x FROM notifications WHERE user_id = $1 AND kind = 'REPORT_REVIEWED'`, [roads.op.id]));
    assert.equal(ok(await api().get('/graph/v1/reports').set(st)).data.length, 1);
    const preview = ok(await api().get('/api/v1/verified/reports/preview?days=7').set(roads.op.auth));
    assert.equal(preview.metrics.cases_received, 1);
  });

  test('the audit catches late, stalled, copy-paste, broken promises, disputed fixes and ignored tags', async () => {
    const ids = [];
    for (let i = 0; i < 3; i++) {
      const c = (await signal(citizen, { title: `Drain blocked ${i}`, place: `Street ${i}`, lat: 50 + i, lng: 50 })).caseId;
      ok(await api().post(`/api/v1/admin/cases/${c}/route`).set(admin.auth).send({ entityId: roads.entity.id }));
      ids.push(c);
    }
    // an unanswered case, three days old
    const late = (await signal(neighbour, { title: 'Wall collapsed', place: 'Old Street', lat: 60, lng: 60 })).caseId;
    ok(await api().post(`/api/v1/admin/cases/${late}/route`).set(admin.auth).send({ entityId: roads.entity.id }));
    await q(`UPDATE cases SET created_at = now() - interval '3 days' WHERE id = $1`, [late]);
    // the same words on three cases, one with a promise that passed
    for (const c of ids) ok(await api().post(`/api/v1/verified/cases/${c}/updates`).set(roads.op.auth).send({ kind: 'RESPONSE', text: 'We will update you within 2 hours.' }), 201);
    await q(`UPDATE case_events SET created_at = now() - interval '5 hours' WHERE case_id = $1 AND kind = 'RESPONSE'`, [ids[0]]);
    // a fix people dispute
    const v = { actor: roads.op.auth };
    for (const to of ['IN_PROGRESS', 'ACTION_TAKEN', 'RESOLVED']) ok(await api().post(`/api/v1/verified/cases/${ids[1]}/status`).set(v.actor).send({ to }));
    const voters = [await makeUser(), await makeUser()];
    for (const u of voters) {
      await q(`INSERT INTO signals (id, case_id, reporter_id, category, severity, title, place) VALUES (gen_random_uuid(), $1, $2, 'INFRASTRUCTURE', 'HIGH', 'Drain still blocked', 'Street 1')`, [ids[1], u.id]);
      ok(await api().post(`/api/v1/cases/${ids[1]}/feedback`).set(u.auth).send({ verdict: 'NO' }));
    }
    // a tag left for three days
    const ignored = await post(neighbour, '@cityroadsdivision please fix the broken footpath, it is dangerous');
    await q(`UPDATE post_mentions SET created_at = now() - interval '3 days' WHERE post_id = $1`, [ignored]);

    const run = ok(await api().post('/api/v1/admin/audits/run').set(admin.auth));
    assert.ok(run.newFindings >= 5, JSON.stringify(run));
    const found = ok(await api().get('/api/v1/verified/audits').set(roads.op.auth)).items;
    const checks = new Set(found.map((f) => f.check_name));
    for (const c of ['unanswered_case', 'copy_paste', 'promise_missed', 'disputed_fix', 'unanswered_tag']) assert.ok(checks.has(c), `missing ${c}: ${[...checks]}`);
    assert.equal(found.find((f) => f.check_name === 'unanswered_case').severity, 'WARN');
    assert.equal(ok(await api().get('/api/v1/verified/audits').set(health.op.auth)).items.some((f) => f.entity_id === roads.entity.id), false, 'accounts see only their own');

    // fixing things clears state findings, history stays
    ok(await api().post(`/api/v1/verified/cases/${late}/updates`).set(roads.op.auth).send({ kind: 'RESPONSE', text: 'Team on site now.' }), 201);
    ok(await api().post(`/api/v1/verified/posts/${ignored}/reply`).set(roads.op.auth).send({ text: 'Sorry for the wait, repair booked.' }), 201);
    await api().post('/api/v1/admin/audits/run').set(admin.auth);
    const open = new Set(ok(await api().get('/api/v1/verified/audits').set(roads.op.auth)).items.map((f) => f.check_name));
    assert.equal(open.has('unanswered_case'), false);
    assert.equal(open.has('unanswered_tag'), false);
    assert.ok(open.has('late_answer'), 'the late answer stays on record');
    const all = ok(await api().get('/api/v1/verified/audits?cleared=true').set(roads.op.auth)).items;
    assert.ok(all.some((f) => f.check_name === 'unanswered_case' && f.cleared_at));

    const st = await token(supremeCreds);
    const board = ok(await api().get('/graph/v1/accountability').set(st)).data;
    const row = board.accounts.find((a) => a.id === roads.entity.id);
    assert.equal(row.has_ai, true);
    assert.ok(row.metrics.audit_fail_open >= 1);
    assert.notEqual(row.review.status, 'on_track');
    assert.ok(ok(await api().get('/graph/v1/audits').set(st)).data.length >= 4, 'copy-paste, broken promise, disputed fix, late answer stay open');
    const aiView = ok(await api().get('/graph/v1/audits').set(await token(aiCreds))).data;
    assert.ok(aiView.every((f) => f.entity_id === roads.entity.id));
  });

  test('Supreme sends every account a brief', async () => {
    const out = ok(await api().post('/api/v1/admin/briefs/send').set(admin.auth).send({ days: 7 }));
    const verified = await one(`SELECT count(*)::int AS n FROM entities WHERE status = 'VERIFIED'`);
    assert.equal(out.sent, verified.n);
    const briefs = ok(await api().get('/api/v1/verified/briefs').set(roads.op.auth)).items;
    assert.equal(briefs.length, 1);
    const b = briefs[0];
    assert.ok(b.content.matchedToYou.length >= 4);
    assert.ok(b.content.auditFindings.length >= 1);
    assert.ok(b.content.asks.length >= 1);
    assert.match(b.summary, /matched to City Roads Division/);
    ok(await api().post(`/api/v1/verified/briefs/${b.id}/read`).set(roads.op.auth));
    const st = await token(supremeCreds);
    const personal = ok(await api().post('/graph/v1/briefs').set(st).send({ entityId: roads.entity.id, note: 'Focus on the disputed drain fix.' }), 201).data;
    const viaAi = ok(await api().get('/graph/v1/briefs').set(await token(aiCreds))).data;
    assert.equal(viaAi[0].id, personal.id);
    assert.equal(viaAi[0].content.fromSupreme, 'Focus on the disputed drain fix.');
    assert.equal(viaAi[0].source, 'SUPREME');
    const overview = ok(await api().get('/api/v1/verified/overview').set(roads.op.auth));
    assert.equal(overview.accountability.unread_briefs, 1);
    assert.ok(ok(await api().get('/api/v1/admin/accountability').set(admin.auth)).accounts.length >= 3);
    ok(await api().get(`/api/v1/admin/accountability/${roads.entity.id}`).set(admin.auth));
  });

  test('the Industry AI receives its account events; Supreme sweeps the new records', async () => {
    await q(`UPDATE agent_apps SET webhook_url = 'http://127.0.0.1:9/hook', webhook_events = $2 WHERE client_id = $1`,
      [aiCreds.clientId, ['post.mentioned', 'brief.created', 'survey.response', 'report.reviewed']]);
    await post(citizen, 'Another one for @cityroadsdivision: signal light broken, please fix');
    const events = (await many(`SELECT d.event FROM webhook_deliveries d JOIN agent_apps a ON a.id = d.app_id WHERE a.client_id = $1`, [aiCreds.clientId])).map((r) => r.event);
    assert.ok(events.includes('post.mentioned'));
    const st = await token(supremeCreds);
    const m = ok(await api().get('/graph/v1/sweep').set(st)).data;
    for (const r of ['surveys', 'tags', 'progress_reports', 'briefs', 'response_audits']) assert.ok(m.resources.some((x) => x.resource === r), r);
    for (const r of ['surveys', 'tags', 'progress_reports', 'briefs', 'response_audits']) {
      const page = ok(await api().get(`/graph/v1/sweep/${r}?limit=500`).set(st));
      assert.ok(page.data.length > 0, r);
      assert.equal(JSON.stringify(page.data).includes(citizen.id), false, `${r} leaks a person`);
    }
  });
});
