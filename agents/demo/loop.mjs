// Drives the whole civic + AI loop against a running server with both agents running:
// citizen signal → Industry AI (L2) proposes routing → admin approves → org agent (L3) drafts →
// org approves (edited) → public response → reporter notified → Ask Supreme (L1) about coverage and the industry picture.
const base = (process.argv[2] || process.env.NEXA_BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (method, path, body, token) => {
  const r = await fetch(`${base}/api/v1${path}`, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json();
  if (!j.success) throw new Error(`${path}: ${j.error?.message}`);
  return j.data;
};
const waitFor = async (label, fn) => {
  for (let i = 0; i < 30; i++) { const v = await fn(); if (v) return v; await sleep(1000); }
  throw new Error(`timed out waiting for ${label} — are both agents running?`);
};

const login = async (l, p) => (await call('POST', '/auth/login', { login: l, password: p })).accessToken;
const admin = await login(process.env.ADMIN_EMAIL || 'admin@nexa.local', process.env.ADMIN_PASSWORD || 'nexa-admin-123');
const org = await login('infra_ops', 'nexa-demo-123');
const citizen = await login('maya', 'nexa-demo-123');

const lat = 10 + Math.random(); const lng = 77 + Math.random();   // fresh spot → fresh case
const sig = await call('POST', '/signals', { id: crypto.randomUUID(), category: 'INFRASTRUCTURE', severity: 'HIGH', title: 'Footbridge planks broken', place: 'Canal Footbridge', lat, lng }, citizen);
console.log(`1  citizen reported → case #${sig.case.caseNo} (${sig.case.status})`);

const route = await waitFor('ROUTE proposal from the Industry or Supreme AI', async () => (await call('GET', '/admin/recommendations', undefined, admin)).items.find((r) => r.caseId === sig.caseId && r.kind === 'ROUTE'));
console.log(`2  ${route.source} AI (${route.app}) proposed: ${route.summary}\n   why: ${route.reason}`);
await call('POST', `/admin/recommendations/${route.id}/decide`, { decision: 'APPROVE' }, admin);
console.log(`3  admin approved → ${(await call('GET', `/cases/${sig.caseId}`)).case.status}`);

const draft = await waitFor('org agent draft', async () => (await call('GET', '/verified/recommendations', undefined, org)).items.find((r) => r.caseId === sig.caseId && r.kind === 'RESPONSE'));
console.log(`4  org agent drafted: "${draft.payload.text}"`);
const before = (await call('GET', `/cases/${sig.caseId}`)).timeline.map((e) => e.kind);
console.log(`   public timeline still: ${before.join(' → ')}  (nothing published yet)`);

await call('POST', `/verified/recommendations/${draft.id}/decide`, { decision: 'APPROVE', editedText: `${draft.payload.text} — Infra Desk` }, org);
const pub = await call('GET', `/cases/${sig.caseId}`);
console.log(`5  org approved → ${pub.case.status}: "${pub.timeline.find((e) => e.kind === 'RESPONSE')?.message}"`);
const notes = (await call('GET', '/notifications', undefined, citizen)).items.filter((n) => n.ref === `case:${sig.caseId}`);
console.log(`6  citizen notified: ${notes.map((n) => n.kind).join(', ')}`);
const ans = await call('POST', '/admin/supreme/query', { question: 'Which cases are unrouted?' }, admin);
console.log(`7  Ask Supreme (${ans.engine}${ans.fallbackFrom ? `, fell back from ${ans.fallbackFrom}` : ''}): ${ans.answer}`);
const cov = await call('POST', '/admin/supreme/query', { question: 'How much of the system has Supreme swept?' }, admin);
console.log(`8  Ask Supreme: ${cov.answer}`);
const intel = await call('GET', '/admin/intelligence?industry=INFRASTRUCTURE', undefined, admin);
const a = intel.algorithms;
console.log(`9  Infrastructure: trend ${a.velocity.trend} · gap ${a.demandSupply.gapScore} (${a.demandSupply.label}) · ${a.recurring.length} recurring place(s) · ${a.similarCases.length} similar pair(s) · ${a.crossIndustry.length} cross-industry hotspot(s)`);
if (!String(ans.engine).startsWith('external:') || route.source !== 'INDUSTRY') process.exitCode = 1;
