// Live verification of a running NEXA: every surface, every level, the simulator at scale.
//   node scripts/verify.mjs [--base http://localhost:8080] [--scale small|city|metro] [--no-load] [--no-agents]
// Writes .run/verify-report.json and exits non-zero if any check fails.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const flag = (k) => args.includes(`--${k}`);
const BASE = (opt('base', process.env.NEXA_BASE_URL || 'http://localhost:8080')).replace(/\/$/, '');
const SCALE = opt('scale', 'small');
const root = fileURLToPath(new URL('../../', import.meta.url));
const results = [];
const color = process.stdout.isTTY ? { g: '\x1b[32m', r: '\x1b[31m', y: '\x1b[33m', d: '\x1b[2m', b: '\x1b[1m', x: '\x1b[0m' } : { g: '', r: '', y: '', d: '', b: '', x: '' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function http(method, path, { body, token, form, raw } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  let payload;
  if (form) { payload = new URLSearchParams(form); } else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  for (let attempt = 0; ; attempt++) {
    res = await fetch(`${BASE}${path}`, { method, headers, body: payload, signal: AbortSignal.timeout(120000) });
    if (res.status !== 429 || attempt >= 5) break;
    await sleep(Number(res.headers.get('retry-after') ?? 5) * 1000);
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, data: raw ? json : json?.data, headers: res.headers };
}
const api = (m, p, o) => http(m, `/api/v1${p}`, o);
const graph = (p, token) => http('GET', `/graph/v1${p}`, { token });

let section = '';
async function check(name, fn) {
  const t = Date.now();
  try {
    const detail = await fn();
    results.push({ section, name, ok: true, ms: Date.now() - t, detail: detail ?? '' });
    console.log(`  ${color.g}✓${color.x} ${name}${detail ? ` ${color.d}${detail}${color.x}` : ''}`);
    return true;
  } catch (e) {
    results.push({ section, name, ok: false, ms: Date.now() - t, detail: e.message });
    console.log(`  ${color.r}✗ ${name}${color.x} — ${e.message}`);
    return false;
  }
}
const note = (name, detail) => { results.push({ section, name, ok: null, detail }); console.log(`  ${color.y}–${color.x} ${name} ${color.d}${detail}${color.x}`); };
const head = (s) => { section = s; console.log(`\n${color.b}${s}${color.x}`); };
const must = (cond, msg) => { if (!cond) throw new Error(msg); };
const expect = (r, status, what) => { must(r.status === status, `${what}: expected ${status}, got ${r.status} ${r.json?.error?.message ?? ''}`); return r.data; };

function envOf(dir) {
  try {
    return Object.fromEntries(readFileSync(`${root}agents/${dir}/.env`, 'utf8').split('\n').map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]));
  } catch { return null; }
}
async function agentToken(env) {
  const r = await http('POST', '/oauth/token', { form: { grant_type: 'client_credentials', client_id: env.NEXA_CLIENT_ID, client_secret: env.NEXA_CLIENT_SECRET }, raw: true });
  must(r.status === 200, `token: ${r.status}`);
  return r.json.access_token;
}

const ctx = { made: [] };

// ── 1. platform ─────────────────────────────────────────────────────
head('Platform');
await check('API is alive', async () => { const r = await http('GET', '/health'); must(r.status === 200, `status ${r.status}`); });
await check('Database and cache are ready', async () => {
  const r = await http('GET', '/ready', { raw: true });
  must(r.status === 200, JSON.stringify(r.json));
  return Object.entries(r.json ?? {}).filter(([, v]) => typeof v === 'string').map(([k, v]) => `${k}: ${String(v).toLowerCase()}`).join(', ');
});
await check('OpenAPI document', async () => { const r = await api('GET', '/openapi.json', { raw: true }); must(r.status === 200 && r.json.paths, 'missing'); return `${Object.keys(r.json.paths).length} paths`; });
await check('Console assets load', async () => {
  for (const f of ['', 'app.js', 'lib.js', 'admin.js', 'org.js', 'command.js', 'charts.js', 'styles.css', 'nexa-mark.svg']) {
    const r = await http('GET', `/console/${f}`);
    must(r.status === 200, `/console/${f} → ${r.status}`);
  }
  return '9 files';
});
await check('Unknown routes answer with the error envelope', async () => { const r = await api('GET', '/nope'); must(r.status === 404 && r.json?.success === false, `got ${r.status}`); });

// ── 2. people ───────────────────────────────────────────────────────
head('Accounts');
const login = async (l, p) => expect(await api('POST', '/auth/login', { body: { login: l, password: p } }), 200, `login ${l}`).accessToken;
await check('Admin signs in', async () => { ctx.admin = await login(process.env.ADMIN_EMAIL || 'admin@nexa.local', process.env.ADMIN_PASSWORD || 'nexa-admin-123'); });
await check('Organisation operator signs in', async () => { ctx.org = await login('infra_ops', 'nexa-demo-123'); });
await check('Citizen signs in', async () => { ctx.citizen = await login('maya', 'nexa-demo-123'); ctx.citizen2 = await login('tony', 'nexa-demo-123'); });
await check('Wrong password is refused', async () => { const r = await api('POST', '/auth/login', { body: { login: 'maya', password: 'nope-nope' } }); must(r.status === 401, `got ${r.status}`); });
await check('Citizens cannot open admin or organisation APIs', async () => {
  for (const p of ['/admin/overview', '/admin/command', '/admin/sim/catalog', '/verified/overview']) {
    const r = await api('GET', p, { token: ctx.citizen });
    must(r.status === 403, `${p} → ${r.status}`);
  }
});

// ── 3. citizen loop ─────────────────────────────────────────────────
head('Citizen loop');
await check('Post, classify, report, group into a case', async () => {
  const text = 'Water pipeline burst near Egmore school, road flooded, please fix urgently';
  const lens = expect(await api('POST', '/lens/analyze', { token: ctx.citizen, body: { text } }), 200, 'lens');
  must(lens.signalSuggested, 'lens did not suggest a report');
  const postId = randomUUID();
  expect(await api('POST', '/posts', { token: ctx.citizen, body: { id: postId, content: text, place: 'Egmore', lat: 13.07 + Math.random() * 0.4, lng: 82 } }), 201, 'post');
  const s = expect(await api('POST', '/signals', { token: ctx.citizen, body: { id: randomUUID(), postId, category: lens.topic, severity: 'HIGH', title: 'Pipeline burst near school', place: 'Egmore', lat: 13.07, lng: 82.3 } }), 201, 'signal');
  ctx.caseId = s.caseId;
  ctx.made.push(s.caseId);
  const again = expect(await api('POST', '/signals', { token: ctx.citizen, body: { id: randomUUID(), category: lens.topic, severity: 'HIGH', title: 'Pipeline burst near school', place: 'Egmore', lat: 13.071, lng: 82.3 } }), 201, 'repeat');
  must(again.caseId === s.caseId, 'repeat report opened a second case');
  const other = expect(await api('POST', '/signals', { token: ctx.citizen2, body: { id: randomUUID(), category: lens.topic, severity: 'HIGH', title: 'Pipe burst', place: 'Egmore', lat: 13.072, lng: 82.3 } }), 201, 'second person');
  const c = expect(await api('GET', `/cases/${other.caseId}`), 200, 'case');
  must(c.case.independentReports === 2, `expected 2 independent voices, got ${c.case.independentReports}`);
  return `case #${c.case.caseNo}: 3 reports, 2 voices (${lens.topic.toLowerCase()})`;
});
await check('Feeds, search, notifications, pulse and responsiveness', async () => {
  for (const p of ['/feed?tab=for_you', '/feed?tab=issues', '/feed?tab=mesh', '/search?q=pipeline', '/cases', '/insights/pulse?window=24h', '/insights/responsiveness', '/trends']) {
    const r = await api('GET', p, { token: ctx.citizen });
    must(r.status === 200, `${p} → ${r.status}`);
  }
  expect(await api('GET', '/notifications', { token: ctx.citizen }), 200, 'notifications');
  return '9 endpoints';
});
await check('Offline phone relays a mesh post for someone else', async () => {
  const id = randomUUID();
  const r = expect(await api('POST', '/sync/push', { token: ctx.citizen2, body: { deviceId: `verify-${Date.now()}`, posts: [{ id, content: 'Relayed over the mesh: bridge railing damaged', senderId: 'another-phone-xyz', authorLabel: 'Neighbour', hopCount: 2 }] } }), 200, 'push');
  must(r.posts[0].status === 'ACCEPTED', JSON.stringify(r.posts[0]));
  // the mesh feed ranks urgent posts above plain ones, so look through a few pages
  let cursor = null; let found = false;
  for (let i = 0; i < 4 && !found; i++) {
    const feed = expect(await api('GET', `/feed?tab=mesh${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), 200, 'mesh feed');
    found = feed.items.some((p) => p.id === id);
    cursor = feed.nextCursor;
    if (!cursor) break;
  }
  must(found, 'relayed post missing from the mesh feed');
  return '2 hops, credited to the original device';
});

// ── 4. three AI levels, live ────────────────────────────────────────
head('Three AI levels (live agents)');
const supremeEnv = envOf('supreme-adapter'); const industryEnv = envOf('industry-adapter'); const orgEnv = envOf('reference-agent');
const agentsUp = !flag('no-agents') && supremeEnv && industryEnv && orgEnv
  && (await Promise.all([8788, 8789, 8787].map((p) => fetch(`http://127.0.0.1:${p}/health`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok).catch(() => false)))).every(Boolean);
if (!agentsUp) {
  note('Live agents', 'not running — start them with `npm run agents` (nexa.sh does this). Built-in engines are still checked below.');
} else {
  await check('Every AI identifies itself (Supreme, sector desk, account Industry AI)', async () => {
    ctx.tokens = { supreme: await agentToken(supremeEnv), industry: await agentToken(industryEnv), org: await agentToken(orgEnv) };
    const lv = await Promise.all(Object.values(ctx.tokens).map(async (t) => expect(await graph('/me', t), 200, 'me').level));
    must(lv.map((l) => l.label).join() === 'Supreme,Sector desk,Industry AI', lv.map((l) => l.label).join());
    return lv.map((l) => `${l.label}${l.industry ? ` (${l.industry.toLowerCase()})` : ''}`).join(' · ');
  });
  await check('Report → sector desk routes → admin approves → account Industry AI drafts → account approves → public', async () => {
    const s = expect(await api('POST', '/signals', { token: ctx.citizen, body: { id: randomUUID(), category: 'INFRASTRUCTURE', severity: 'HIGH', title: 'Footbridge planks broken', place: 'Canal Footbridge', lat: 10 + Math.random(), lng: 77 + Math.random() } }), 201, 'signal');
    ctx.made.push(s.caseId);
    // the sector desk scans on events and on its own timer, so allow a full scan cycle
    const wait = async (label, fn) => { for (let i = 0; i < 90; i++) { const v = await fn(); if (v) return v; await sleep(750); } throw new Error(`timed out waiting for ${label}`); };
    const route = await wait('a route proposal', async () => (await api('GET', '/admin/recommendations', { token: ctx.admin })).data.items.find((r) => r.caseId === s.caseId && r.kind === 'ROUTE'));
    must(route.source === 'INDUSTRY', `route came from ${route.source}, expected the Industry AI`);
    const orgId = expect(await graph('/me', ctx.tokens.org), 200, 'org me').entity.id;
    let how = 'approved';
    if (route.payload.entityId === orgId) {
      expect(await api('POST', `/admin/recommendations/${route.id}/decide`, { token: ctx.admin, body: { decision: 'APPROVE' } }), 200, 'approve route');
    } else {
      // the Industry AI picked another organisation (e.g. a simulated one with more capacity); the
      // demo organisation agent only sees its own cases, so a person routes it there instead
      expect(await api('POST', `/admin/recommendations/${route.id}/decide`, { token: ctx.admin, body: { decision: 'REJECT', note: 'verification routes to the demo organisation' } }), 200, 'reject route');
      expect(await api('POST', `/admin/cases/${s.caseId}/route`, { token: ctx.admin, body: { entityId: orgId } }), 200, 'route by hand');
      how = `proposed ${route.summary.split(' to ').pop()}, routed by hand to the demo organisation`;
    }
    const draft = await wait('the organisation draft', async () => (await api('GET', '/verified/recommendations', { token: ctx.org })).data.items.find((r) => r.caseId === s.caseId && r.kind === 'RESPONSE'));
    const before = expect(await api('GET', `/cases/${s.caseId}`), 200, 'case').timeline.map((e) => e.kind);
    must(!before.includes('RESPONSE'), 'a draft was published before approval');
    expect(await api('POST', `/verified/recommendations/${draft.id}/decide`, { token: ctx.org, body: { decision: 'APPROVE', editedText: `${draft.payload.text} (verified)` } }), 200, 'approve draft');
    const after = expect(await api('GET', `/cases/${s.caseId}`), 200, 'case');
    must(after.case.status === 'ACKNOWLEDGED', after.case.status);
    return `case #${after.case.caseNo} acknowledged (route ${how})`;
  });
  await check('Ask Supreme is answered by the connected Supreme AI', async () => {
    const a = expect(await api('POST', '/admin/supreme/query', { token: ctx.admin, body: { question: 'How much of the system has Supreme swept?' } }), 200, 'ask');
    must(String(a.engine).startsWith('external:'), `answered by ${a.engine}`);
    return a.answer.slice(0, 80);
  });
  await check('Supreme sweeps every bit, and no private field is ever in it', async () => {
    const t = ctx.tokens.supreme;
    const m = expect(await graph('/sweep', t), 200, 'manifest').data;
    let rows = 0;
    const leaks = ['password_hash', '"email"', 'client_secret', 'webhook_secret', 'whsec_', 'nxk_', 'reporter_id', 'reporter_device_id', 'public_key', 'refresh'];
    for (const r of m.resources) {
      let cursor = '';
      for (;;) {
        const page = expect(await graph(`/sweep/${r.resource}?limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, t), 200, r.resource);
        rows += page.data.length;
        const blob = JSON.stringify(page.data);
        for (const l of leaks) must(!blob.includes(l), `${r.resource} contains ${l}`);
        if (page.done) break;
        cursor = page.nextCursor;
      }
    }
    const after = expect(await graph('/sweep', t), 200, 'manifest').data;
    must(after.everyResourceSwept, 'not every resource completed');
    return `${rows.toLocaleString()} rows across ${m.resources.length} resources, coverage ${Math.round(after.coverage * 100)}%`;
  });
  await check('The sector desk is fenced to its sector', async () => {
    const t = ctx.tokens.industry;
    must((await graph('/cases?category=TRANSPORT', t)).status === 403, 'could filter another industry');
    must((await graph('/sweep', t)).status === 403, 'could sweep');
    must((await graph('/intelligence?industry=HEALTH', t)).status === 403, 'could read another industry');
    const cases = expect(await graph('/cases?limit=100', t), 200, 'cases').data;
    must(cases.every((c) => c.category === 'INFRASTRUCTURE'), 'saw a case outside its industry');
    return `${cases.length} infrastructure cases, nothing else`;
  });
  await check('An account\'s Industry AI is fenced to its own account', async () => {
    const t = ctx.tokens.org;
    for (const p of ['/posts', '/entities', '/sweep', '/audit', '/accountability']) must((await graph(p, t)).status === 403, `${p} was allowed`);
    const field = expect(await graph('/intelligence', t), 200, 'own field').data;
    must(field.scope === 'own-field' && !('routing' in field.algorithms), 'saw other accounts\' queues');
    const me = expect(await graph('/me', t), 200, 'me');
    const cases = expect(await graph('/cases?limit=100', t), 200, 'cases').data;
    must(cases.every((c) => c.entity?.id === me.entity.id), 'saw another organisation\'s case');
    return `${cases.length} own cases`;
  });
  await check('Webhooks reach the running agents', async () => {
    const w = expect(await api('GET', '/admin/webhooks', { token: ctx.admin }), 200, 'webhooks').items;
    const recent = w.filter((x) => Date.now() - new Date(x.created_at).getTime() < 10 * 60e3);
    const delivered = recent.filter((x) => x.status === 'DELIVERED');
    must(delivered.length > 0, 'no delivered webhooks in the last 10 minutes');
    return `${delivered.length}/${recent.length} delivered recently`;
  });
}

// ── 4a. accounts: tags, surveys, reports, briefs, audit ─────────────
head('Accounts and Supreme accountability');
await check('A tag reaches the account and its Industry AI drafts the reply', async () => {
  const me = expect(await api('GET', '/verified/overview', { token: ctx.org }), 200, 'org overview');
  ctx.orgHandle = me.entity.handle;
  const r = expect(await api('POST', '/posts', { token: ctx.citizen, body: { id: randomUUID(), content: `@${ctx.orgHandle} the footpath near the market is broken, please fix it` } }), 201, 'post');
  const postId = r.post?.id ?? r.id;
  if (!agentsUp) {
    const tags = expect(await api('GET', '/verified/mentions?status=open', { token: ctx.org }), 200, 'tags').items;
    must(tags.some((t) => t.post_id === postId), 'tag not recorded');
    expect(await api('POST', `/verified/posts/${postId}/reply`, { token: ctx.org, body: { text: 'Thanks, logged for repair.' } }), 201, 'reply');
    return `@${ctx.orgHandle} tagged and answered by hand (agents not running)`;
  }
  let draft;
  for (let i = 0; i < 40 && !draft; i++) {
    draft = expect(await api('GET', '/verified/recommendations', { token: ctx.org }), 200, 'queue').items.find((x) => x.kind === 'REPLY' && x.postId === postId);
    if (!draft) await sleep(750);
  }
  must(draft, 'the Industry AI did not draft a reply');
  expect(await api('POST', `/verified/recommendations/${draft.id}/decide`, { token: ctx.org, body: { decision: 'APPROVE' } }), 200, 'approve reply');
  const answered = expect(await api('GET', '/verified/mentions?status=answered', { token: ctx.org }), 200, 'answered').items;
  must(answered.some((t) => t.post_id === postId), 'tag not marked answered');
  return `@${ctx.orgHandle}: "${draft.payload.text.slice(0, 60)}…" published under the account`;
});
await check('Surveys: each person answers once, the account sees totals only', async () => {
  const s = expect(await api('POST', '/verified/surveys', { token: ctx.org, body: {
    title: `Verify survey ${Date.now()}`, questions: [{ type: 'CHOICE', text: 'Is the road usable?', options: ['Yes', 'No'] }, { type: 'RATING', text: 'Rate the repair' }],
  } }), 201, 'survey');
  const open = expect(await api('GET', '/surveys', { token: ctx.citizen2 }), 200, 'open surveys').items;
  const mine = open.find((x) => x.id === s.id);
  must(mine, 'citizen cannot see the survey');
  const [q1, q2] = mine.questions.map((x) => x.id);
  expect(await api('POST', `/surveys/${s.id}/responses`, { token: ctx.citizen2, body: { answers: { [q1]: 'No', [q2]: 2 } } }), 201, 'answer');
  must((await api('POST', `/surveys/${s.id}/responses`, { token: ctx.citizen2, body: { answers: { [q1]: 'Yes' } } })).status === 409, 'answered twice');
  const r = expect(await api('GET', `/verified/surveys/${s.id}`, { token: ctx.org }), 200, 'results');
  must(r.responses === 1 && r.results[0].counts.No === 1, JSON.stringify(r.results[0]));
  expect(await api('POST', `/verified/surveys/${s.id}/close`, { token: ctx.org }), 200, 'close');
  return '1 answer, second attempt refused, totals only';
});
await check('Progress reports reach Supreme and get reviewed', async () => {
  if (agentsUp) {
    let rep;
    for (let i = 0; i < 20 && !rep; i++) {
      rep = expect(await api('GET', '/verified/reports', { token: ctx.org }), 200, 'reports').items.find((x) => x.source === 'AGENT');
      if (!rep) await sleep(1000);
    }
    must(rep, 'the Industry AI never sent a report');
    must(rep.review?.status, 'report not reviewed');
    return `Industry AI report: ${rep.review.status}${rep.review.score != null ? ` (${rep.review.score})` : ''}, reviewed by ${rep.reviewSource === 'SUPREME' ? 'the Supreme AI' : 'Supreme rules'}`;
  }
  const r = expect(await api('POST', '/verified/reports', { token: ctx.org, body: { days: 7, narrative: 'Verification report' } }), 201, 'report');
  return `report reviewed: ${r.review.status}`;
});
await check('Supreme audits every account and sends each a brief', async () => {
  const audit = expect(await api('POST', '/admin/audits/run', { token: ctx.admin }), 200, 'audit');
  const sent = expect(await api('POST', '/admin/briefs/send', { token: ctx.admin, body: { days: 7 } }), 200, 'briefs');
  const briefs = expect(await api('GET', '/verified/briefs', { token: ctx.org }), 200, 'org briefs').items;
  must(briefs.length && briefs[0].content?.asks, 'no brief reached the account');
  const board = expect(await api('GET', '/admin/accountability', { token: ctx.admin }), 200, 'board');
  must(board.accounts.length === sent.sent, `${board.accounts.length} accounts, ${sent.sent} briefs`);
  return `${sent.sent} briefs; audit open: ${audit.open.fail} fail, ${audit.open.warn} warn, ${audit.open.info} note`;
});

// ── 4b. language model ──────────────────────────────────────────────
const brainHealth = async () => fetch('http://127.0.0.1:9100/health', { signal: AbortSignal.timeout(1500) }).then((r) => r.json()).catch(() => null);
const brain = agentsUp ? await brainHealth() : null;
if (brain) {
  head('Language model (LLM brain)');
  await check('Every level thought with the model', async () => {
    const h = await brainHealth();
    const ready = Object.entries(h.levels).filter(([, d]) => d.ready).map(([l]) => l);
    must(ready.length, `no level has a ready model: ${Object.values(h.levels).map((d) => d.problem).join('; ')}`);
    for (const l of ready) must(h.byLevel[l] > 0, `${l} has a model but it was never called`);
    must(h.failures === 0, `${h.failures} failed call(s): ${h.lastError}`);
    return `${h.calls} calls — ${Object.entries(h.levels).map(([l, d]) => `${l}: ${d.ready ? `${d.provider}${d.model ? ` ${d.model}` : ''} ×${h.byLevel[l]}` : 'built-in rules'}`).join(', ')}`;
  });
  await check('Invalid model output is rejected before it reaches NEXA', async () => {
    const h = await brainHealth();
    const mock = Object.values(h.levels).some((d) => String(d.endpoint).includes('127.0.0.1:9199'));
    if (!mock) return `${h.rejected} rejected so far (a real model may produce none)`;
    must(h.rejected > 0, 'the stand-in model sends invalid proposals on purpose; none were rejected');
    const recs = [];
    for (const st of ['PENDING', 'APPROVED', 'REJECTED']) recs.push(...expect(await api('GET', `/admin/recommendations?status=${st}`, { token: ctx.admin }), 200, 'recs').items);
    must(!recs.some((r) => r.payload?.entityId === '00000000-0000-0000-0000-000000000000'), 'an invented organisation reached NEXA');
    must(!recs.some((r) => r.kind === 'PUBLISH_NOW'), 'an invalid kind reached NEXA');
    return `${h.rejected} invalid item(s) dropped`;
  });
} else if (agentsUp) {
  note('Language model', 'not connected — the built-in engines answered (./nexa.sh --llm or --llm-mock to add one)');
}

// ── 5. simulator: every problem through every level ────────────────
head('Simulator — every problem through every level');
const cat = await api('GET', '/admin/sim/catalog', { token: ctx.admin });
if (cat.status === 403) {
  note('Simulator', 'turned off on this server (SIMULATOR=1 turns it on)');
} else {
  const templates = cat.data.templates;
  const outcomes = ['fixed', 'not_fixed', 'partly', 'open'];
  let n = 0;
  for (const [i, t] of templates.entries()) {
    const outcome = outcomes[i % outcomes.length];
    await check(`${t.title} (${t.industry.toLowerCase()}, ${outcome.replace('_', ' ')})`, async () => {
      const r = expect(await api('POST', '/admin/sim/scenario', { token: ctx.admin, body: { templateId: t.id, place: cat.data.places[i % cat.data.places.length], reporters: 6 + (i % 4) * 5, repeats: 2, bystanders: 4, likes: 15, outcome } }), 201, 'scenario');
      const lanes = new Set(r.trace.map((x) => x.lane));
      for (const l of ['citizens', 'count', 'industry', 'supreme']) must(lanes.has(l), `no ${l} step`);
      const c = r.stats.case;
      if (r.trace.some((x) => x.key === 'unserved')) {
        // every organisation in the industry is at capacity: the correct outcome is an unrouted case
        must(c.status === 'DETECTED', `unserved case ended ${c.status}`);
        n++;
        return `#${c.caseNo} left unrouted — every ${t.industry.toLowerCase()} organisation is at capacity (correct)`;
      }
      // "partly fixed" can legitimately be reopened when most reporters say it is not fixed
      const want = { fixed: ['RESOLVED'], partly: ['PARTIALLY_RESOLVED', 'REOPENED'], not_fixed: ['REOPENED'], open: ['ACKNOWLEDGED'] }[outcome];
      must(want.includes(c.status), `ended ${c.status}, expected ${want.join(' or ')}`);
      must(c.voices === 6 + (i % 4) * 5, `counted ${c.voices} voices`);
      n++;
      return `#${c.caseNo} ${c.status.toLowerCase()}, ${c.voices} voices, ${r.trace.length} steps, ${r.stats.totalMs} ms`;
    });
  }
  await check('Live simulation runs through the real system and stops cleanly', async () => {
    const was = expect(await api('GET', '/admin/sim/live', { token: ctx.admin }), 200, 'live state');
    if (was.running) return `already running (${was.stats.actions} actions) — left as it is`;
    expect(await api('POST', '/admin/sim/live/start', { token: ctx.admin, body: { speed: 'fast' } }), 201, 'start');
    await sleep(8000);
    const st = expect(await api('GET', '/admin/sim/live', { token: ctx.admin }), 200, 'state');
    expect(await api('POST', '/admin/sim/live/stop', { token: ctx.admin }), 200, 'stop');
    must(st.stats.actions >= 5, `only ${st.stats.actions} actions`);
    must(st.stats.errors === 0, st.events.filter((e) => e.kind === 'error').map((e) => e.text).join('; '));
    return `${st.stats.actions} actions in 8 s: ${st.stats.reports} reports, ${st.stats.tags} tags, ${st.stats.aiDrafts} AI drafts, ${st.stats.approvals} approvals`;
  });
  await check('A problem written in free text is classified and handled', async () => {
    const r = expect(await api('POST', '/admin/sim/scenario', { token: ctx.admin, body: { text: 'Huge garbage dump burning near the lake, smoke everywhere, please clear it', place: 'Velachery', reporters: 12, outcome: 'fixed' } }), 201, 'scenario');
    must(r.stats.case.category === 'ENVIRONMENT', r.stats.case.category);
    return `classified as ${r.stats.case.category.toLowerCase()}`;
  });

  // ── 6. full scale ────────────────────────────────────────────────
  head(`Full-scale simulation (${SCALE})`);
  if (flag('no-load')) {
    note('Full-scale run', 'skipped (--no-load)');
  } else {
    await check(`Simulate a ${SCALE} city and work its cases`, async () => {
      const start = await api('POST', '/admin/sim/load', { token: ctx.admin, body: { scale: SCALE, days: 30 } });
      const runId = start.status === 409 ? start.json.error.details.runId : expect(start, 202, 'start').runId;
      let last = '';
      for (let i = 0; i < 1800; i++) {
        const r = expect(await api('GET', `/admin/sim/runs/${runId}`, { token: ctx.admin }), 200, 'run');
        const line = `${r.stats?.phase ?? ''} ${r.stats?.incidentProgress ?? ''}`.trim();
        if (line !== last && process.stdout.isTTY) { process.stdout.write(`    ${color.d}${line}${color.x}\n`); last = line; }
        if (r.status === 'FAILED') throw new Error(r.error);
        if (r.status === 'DONE') { ctx.load = r.stats; break; }
        await sleep(1000);
      }
      must(ctx.load, 'did not finish in 30 minutes');
      const s = ctx.load;
      const L = Object.fromEntries(s.ledger.map(([k, v]) => [k, v]));
      must(L['Cases formed'] <= L['Incidents planned'], 'more cases than incidents');
      must(L['Independent voices on cases'] <= L['Reports filed'], 'more voices than reports');
      must(s.sweep.coverage === 1 && s.sweep.everyResourceSwept, 'sweep incomplete');
      must(s.pulse.peaks7d >= 1, 'the planted flood surge was not detected as a peak');
      return `${L['Posts'].toLocaleString()} posts, ${L['Reports filed'].toLocaleString()} reports → ${L['Cases formed']} cases, ${s.sweep.rows.toLocaleString()} rows swept`;
    });
    if (ctx.load) {
      const b = ctx.load.benchmark;
      const budget = { 'pulse 7d': 3000, 'pulse 30d': 5000, responsiveness: 2000, 'system intelligence (all industries)': 5000, 'industry intelligence (slowest)': 8000, 'supreme full sweep': 60000 };
      for (const [k, limit] of Object.entries(budget)) {
        await check(`${k} within ${limit / 1000} s`, async () => { must(b[k] <= limit, `${b[k]} ms`); return `${b[k]} ms`; });
      }
      await check('Demand vs supply is scored for every industry', async () => {
        must(ctx.load.industries.length === 9 && ctx.load.industries.every((i) => typeof i.gap === 'number'), 'missing scores');
        const worst = [...ctx.load.industries].sort((a, b) => b.gap - a.gap)[0];
        return `most undersupplied: ${worst.industry.toLowerCase()} (${worst.gap}, ${worst.gapLabel})`;
      });
    }
  }
}

// ── 6b. data collection, matching, the Industry portal ─────────────
head('Data collection, matching and the Industry portal');
await check('Data explorer counts every bit without naming anyone', async () => {
  const d = expect(await api('GET', '/admin/data?days=30', { token: ctx.admin }), 200, 'data');
  must(d.daily.length === 30 && d.hourly.length === 24, 'series incomplete');
  must(d.totals.people <= d.totals.posts, 'more people than posts');
  const csv = await http('GET', '/api/v1/admin/data?days=30&format=csv&table=byPlace', { token: ctx.admin });
  must(csv.status === 200 && csv.text.startsWith('place,'), `csv: ${csv.status}`);
  const mine = expect(await api('GET', '/verified/data?days=30', { token: ctx.org }), 200, 'account data');
  return `${d.totals.posts.toLocaleString()} posts from ${d.totals.people.toLocaleString()} people, ${d.totals.reports.toLocaleString()} reports; top words: ${d.keywords.slice(0, 5).map((k) => k.word).join(', ')}; the account sees ${mine.totals.posts.toLocaleString()}`;
});
await check('Every open problem is matched or has ranked candidates', async () => {
  const m = expect(await api('GET', '/admin/matching', { token: ctx.admin }), 200, 'matching');
  for (const p of m.problems.filter((x) => !x.matched)) must(p.unserved || Array.isArray(p.candidates), `#${p.caseNo} has no candidates list`);
  return `${m.kpi.open} open, ${Math.round(m.kpi.matchedShare * 100)}% matched, ${m.unserved.length} unserved sector(s)`;
});
await check('Industry portal runs on its own port', async () => {
  const portal = /-\d+\./.test(BASE) ? BASE.replace(/-\d+\./, '-8081.') : BASE.replace(/:(\d+)(\/|$)/, ':8081$2');
  const r = await fetch(`${portal}/`, { redirect: 'manual', signal: AbortSignal.timeout(5000) }).catch((e) => ({ status: 0, e }));
  must(r.status === 302 && r.headers.get('location') === '/industry/', `port 8081 answered ${r.status}`);
  const page = await fetch(`${portal}/industry/`, { signal: AbortSignal.timeout(5000) });
  must(page.ok && (await page.text()).includes('industry.js'), 'portal page missing');
  return `${portal}/industry/`;
});

// ── 7. dashboards ───────────────────────────────────────────────────
head('Dashboards and intelligence');
await check('Command center', async () => {
  const d = expect(await api('GET', '/admin/command', { token: ctx.admin }), 200, 'command');
  must(d.matrix.length === 9 && d.matrix.every((r) => r.days.length === 14), 'pulse wall incomplete');
  must(d.funnel.reported >= d.funnel.routed && d.funnel.routed >= d.funnel.confirmed, 'funnel out of order');
  return `${d.funnel.reported} cases in 30 days, ${d.map.length} on the map`;
});
await check('Industry intelligence for every industry and for all', async () => {
  const all = expect(await api('GET', '/admin/intelligence?industry=ALL', { token: ctx.admin }), 200, 'all');
  for (const i of all.industries) {
    const x = expect(await api('GET', `/admin/intelligence?industry=${i.industry}&window=30d`, { token: ctx.admin }), 200, i.industry);
    for (const k of ['velocity', 'hotPlaces', 'demandSupply', 'recurring', 'similarCases', 'crossIndustry', 'routing', 'organisations']) must(k in x.algorithms, `${i.industry} missing ${k}`);
  }
  return `${all.industries.length} industries, ${all.crossIndustry.length} cross-industry hotspots`;
});
await check('Admin console data endpoints', async () => {
  const paths = ['/admin/overview', '/admin/cases', '/admin/recommendations', '/admin/entities', '/admin/users', '/admin/supreme-apps', '/admin/webhooks', '/admin/audit', '/admin/health', '/admin/sim/runs'];
  for (const p of paths) { const r = await api('GET', p, { token: ctx.admin }); must(r.status === 200, `${p} → ${r.status}`); }
  return `${paths.length} endpoints`;
});
await check('Organisation console data endpoints', async () => {
  const paths = ['/verified/overview', '/verified/cases', '/verified/recommendations', '/verified/agent-apps'];
  for (const p of paths) { const r = await api('GET', p, { token: ctx.org }); must(r.status === 200, `${p} → ${r.status}`); }
  return `${paths.length} endpoints`;
});

// ── tidy up: close the cases this run opened, so they don't pile up on the Problems page ──
for (const id of new Set(ctx.made)) {
  await api('POST', `/admin/cases/${id}/status`, { token: ctx.admin, body: { to: 'CLOSED', message: 'Closed by the verification run' } }).catch(() => {});
}

// ── report ──────────────────────────────────────────────────────────
head('Not covered by this run');
note('Android APK', 'compiled by `./nexa.sh --apk` or the Android APK GitHub Action; needs the Android SDK');
note('Real phones over Bluetooth', 'the mesh relay rules are unit-tested; a radio test needs two or three phones (README → manual test)');
if (brain && Object.values(brain.levels).some((d) => String(d.endpoint).includes('127.0.0.1:9199'))) note('Your real model', 'the LLM path was tested with the free stand-in; run ./nexa.sh --llm with your key to test the real one');
else if (!brain) note('A language model', 'not connected in this run; ./nexa.sh --llm-mock tests the wiring free, --llm with your key');

const failed = results.filter((r) => r.ok === false);
const passed = results.filter((r) => r.ok === true);
mkdirSync(`${root}.run`, { recursive: true });
writeFileSync(`${root}.run/verify-report.json`, JSON.stringify({ base: BASE, scale: SCALE, at: new Date().toISOString(), passed: passed.length, failed: failed.length, results, load: ctx.load ?? null }, null, 2));
console.log(`\n${failed.length ? color.r : color.g}${color.b}${passed.length} passed, ${failed.length} failed${color.x}  ${color.d}report: .run/verify-report.json${color.x}`);
process.exit(failed.length ? 1 : 0);
