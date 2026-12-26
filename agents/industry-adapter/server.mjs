// NEXA Industry adapter — the bridge between NEXA and an industry-level (L2) AI.
//
// One process per industry app. It scans the whole industry on a timer and on every relevant
// webhook, reads NEXA's industry algorithms, and turns what it finds into
//   · internal analysis on the affected cases (recurring place, possible duplicate, cross-industry co-occurrence)
//   · ROUTE proposals for unrouted cases (best-matched verified organisation in the industry)
// Everything is a proposal or an internal note. A person approves in the console.
//
//   POST /nexa/webhook   ← signed events tagged with this industry
//   GET  /health         → last scan summary
//
// Plug-in point: INDUSTRY_BRAIN_URL. If set, each scan is forwarded there as
//   { kind: 'scan', industry, intelligence }            → reply { analyses: [...], recommendations: [...] }
//   { kind: 'event', industry, event }                  → fire-and-forget
// and the reply is used instead of the built-in rules (which still run if the brain fails).
//
// Run:  node agents/industry-adapter/server.mjs     (reads agents/industry-adapter/.env)
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { NexaClient, loadEnv, readBody, verifySignature } from '../sdk/nexa-client.mjs';

await loadEnv(fileURLToPath(new URL('.env', import.meta.url)));
const env = process.env;
const PORT = Number(env.INDUSTRY_PORT || 8789);
const SCAN_SECONDS = Number(env.INDUSTRY_SCAN_SECONDS || 120);
const MIN_ROUTE_CONFIDENCE_VOICES = Number(env.INDUSTRY_ROUTE_MIN_VOICES || 1);
const log = (event, extra = {}) => console.log(JSON.stringify({ ts: new Date().toISOString(), agent: 'industry', event, ...extra }));

const nexa = new NexaClient({ baseUrl: env.NEXA_BASE_URL || 'http://localhost:8080', clientId: env.NEXA_CLIENT_ID, clientSecret: env.NEXA_CLIENT_SECRET });
const me = await nexa.me();
if (me.app.kind !== 'INDUSTRY') throw new Error(`These credentials belong to a ${me.app.kind} app, not an Industry app`);
const INDUSTRY = me.level.industry;
const MODEL = env.INDUSTRY_MODEL_NAME || 'nexa-industry-rules';
log('connected', { app: me.app.name, industry: INDUSTRY, scopes: me.grantedScopes });

const lower = (s) => s.charAt(0) + s.slice(1).toLowerCase();

async function brain(kind, body) {
  const res = await fetch(env.INDUSTRY_BRAIN_URL, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind, industry: INDUSTRY, ...body }),
    signal: AbortSignal.timeout(Number(env.INDUSTRY_BRAIN_TIMEOUT_MS || 20000)),
  });
  if (!res.ok) throw new Error(`brain HTTP ${res.status}`);
  return res.json();
}

// ── built-in rules: turn algorithm output into notes and proposals ─────────
function rules(x) {
  const a = x.algorithms;
  const analyses = [];
  const recommendations = [];

  for (const r of a.recurring) {
    for (const item of r.items.filter((i) => !['CLOSED', 'RESOLVED'].includes(i.status))) {
      analyses.push({
        caseId: item.id, key: `recurring:${r.place}:${r.cases}`,
        summary: `Recurring place: ${r.cases} ${INDUSTRY.toLowerCase()} case(s) at ${r.place} in ${r.windowDays} days${r.reopened ? `, ${r.reopened} reopened` : ''}. Worth checking for a shared, systemic cause.`,
        findings: { algorithm: 'recurring', place: r.place, cases: r.items.map((i) => i.caseNo), reopened: r.reopened },
        confidence: r.cases >= 3 || r.reopened ? 'MEDIUM' : 'LOW',
      });
    }
  }
  for (const p of a.similarCases) {
    for (const [self, other] of [[p.a, p.b], [p.b, p.a]]) {
      analyses.push({
        caseId: self.id, key: `similar:${other.id}`,
        summary: `Possibly the same problem as case #${other.caseNo} "${other.title}" (text similarity ${p.similarity}${p.distanceKm != null ? `, ${p.distanceKm} km apart` : ''}).`,
        findings: { algorithm: 'similarCases', otherCase: other.caseNo, similarity: p.similarity, distanceKm: p.distanceKm },
        confidence: p.similarity >= 0.6 ? 'MEDIUM' : 'LOW',
      });
    }
  }
  for (const h of a.crossIndustry) {
    const others = Object.entries(h.otherIndustries).map(([k, n]) => `${lower(k)} ×${n}`).join(', ');
    for (const r of a.recurring.filter((x) => x.place === h.place).flatMap((x) => x.items)) {
      analyses.push({
        caseId: r.id, key: `cross:${h.place}:${h.total_cases}`,
        summary: `Other industries also have cases at ${h.place} (${others}). Co-occurrence only — not evidence of a common cause.`,
        findings: { algorithm: 'crossIndustry', place: h.place, industries: h.industries }, confidence: 'LOW',
      });
    }
  }
  for (const r of a.routing) {
    const best = r.candidates[0];
    if (!best || r.case.independentReports < MIN_ROUTE_CONFIDENCE_VOICES) continue;
    recommendations.push({
      caseId: r.case.id,
      kind: 'ROUTE',
      summary: `Route "${r.case.title}" to ${best.name}`,
      reason: `${r.case.independentReports} independent voice(s), severity ${r.case.severity}. Best match in ${lower(INDUSTRY)}: ${best.why.join('; ')}.`,
      payload: { entityId: best.entityId },
      evidence: [{ type: 'case', id: r.case.id }, ...r.candidates.map((c) => ({ type: 'entity', id: c.entityId, score: c.score }))],
      confidence: r.case.independentReports >= 3 && best.why[0]?.startsWith('service area') ? 'HIGH' : 'MEDIUM',
    });
  }
  return { analyses, recommendations };
}

// ── apply, without repeating ourselves ────────────────────────────────
const noted = new Set();
async function alreadyNoted(caseId, key) {
  if (noted.has(`${caseId}|${key}`)) return true;
  const c = await nexa.case(caseId);
  const mine = c.timeline.filter((e) => e.kind === 'AI_ANALYSIS' && e.actor_label === me.app.name);
  const found = mine.some((e) => e.data?.findings?.key === key);
  if (found) noted.add(`${caseId}|${key}`);
  return found ? true : c;
}

const NOTES_PER_SCAN = Number(env.INDUSTRY_NOTES_PER_SCAN || 15);

async function apply({ analyses = [], recommendations = [] }) {
  let notes = 0; let recs = 0; let errors = 0;
  // routing first: a case waiting for an organisation matters more than a note
  const mine = await nexa.myRecommendations();
  for (const rec of recommendations.slice(0, 20)) {
    try {
      if (mine.some((m) => m.caseId === rec.caseId && m.kind === rec.kind && m.status === 'PENDING')) continue;
      const c = await nexa.case(rec.caseId);
      if (rec.kind === 'ROUTE' && (c.entity || c.pendingRecommendations.some((p) => p.kind === 'ROUTE'))) continue;   // routed, or another level already proposed
      const { caseId, ...body } = rec;
      await nexa.recommend(caseId, body);
      recs += 1;
      log('recommended', { caseId, kind: rec.kind, summary: rec.summary });
    } catch (e) { errors += 1; log('recommend_failed', { caseId: rec.caseId, message: e.message }); }
  }
  // notes: a few per scan, so a large backlog never floods the API; the rest follow on later scans
  let checked = 0;
  for (const an of analyses) {
    if (notes >= NOTES_PER_SCAN || checked >= NOTES_PER_SCAN * 3) break;
    try {
      const key = an.key ?? `${an.findings?.algorithm ?? 'note'}:${an.summary}`.slice(0, 120);
      if (noted.has(`${an.caseId}|${key}`)) continue;
      checked += 1;
      const state = await alreadyNoted(an.caseId, key);
      if (state === true) continue;
      await nexa.analyze(an.caseId, { summary: an.summary, findings: { ...an.findings, key }, confidence: an.confidence ?? 'LOW', model: MODEL });
      noted.add(`${an.caseId}|${key}`);
      notes += 1;
    } catch (e) { errors += 1; log('note_failed', { caseId: an.caseId, message: e.message }); }
  }
  return { notes, recs, errors };
}

let last = { at: null, notes: 0, recs: 0, trend: null, gap: null };
let scanning = null;
let rescan = null;   // an event that arrived while a scan was running: never dropped
async function scan(reason) {
  if (scanning) { rescan = reason; return scanning; }
  scanning = (async () => {
    try {
      const x = await nexa.intelligence({ window: env.INDUSTRY_WINDOW || '7d' });
      let plan = null;
      if (env.INDUSTRY_BRAIN_URL) {
        try { plan = await brain('scan', { intelligence: x }); } catch (e) { log('brain_failed', { message: e.message }); }
      }
      const out = await apply(plan && (plan.analyses || plan.recommendations) ? plan : rules(x));
      last = { at: new Date().toISOString(), reason, ...out, trend: x.algorithms.velocity.trend, gap: x.algorithms.demandSupply.label, unrouted: x.algorithms.routing.length };
      log('scanned', last);
    } catch (e) {
      log('scan_failed', { message: e.message });
    } finally {
      scanning = null;
      if (rescan) {
        const next = rescan;
        rescan = null;
        setTimeout(() => scan(next), 500);
      }
    }
  })();
  return scanning;
}

let debounce = null;
const seen = new Set();
function onEvent(evt) {
  if (seen.has(evt.id)) return;
  seen.add(evt.id);
  if (seen.size > 10000) seen.clear();
  if (env.INDUSTRY_BRAIN_URL) brain('event', { event: evt }).catch((e) => log('brain_event_failed', { message: e.message }));
  if (['case.created', 'case.updated', 'signal.created', 'feedback.received'].includes(evt.event)) {
    clearTimeout(debounce);
    debounce = setTimeout(() => scan(evt.event), 1500);
  }
}

const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') return json(res, 200, { ok: true, app: me.app.name, industry: INDUSTRY, lastScan: last });
  if (req.method !== 'POST' || req.url !== '/nexa/webhook') return json(res, 404, { error: 'not found' });
  let raw;
  try { raw = await readBody(req); } catch { return json(res, 413, { error: 'too large' }); }
  if (!verifySignature(raw, req.headers['x-nexa-signature-256'], env.NEXA_WEBHOOK_SECRET)) {
    log('bad_signature');
    return json(res, 401, { error: 'bad signature' });
  }
  let body;
  try { body = JSON.parse(raw.toString('utf8')); } catch { return json(res, 400, { error: 'bad json' }); }
  res.writeHead(204).end();
  onEvent(body);
});

server.on('error', (e) => {
  log('fatal', { message: e.code === 'EADDRINUSE' ? `port ${PORT} is already in use — is another copy running?` : e.message });
  process.exit(1);
});

server.listen(PORT, async () => {
  log('listening', { port: PORT });
  if (env.INDUSTRY_PUBLIC_URL) {
    const url = `${env.INDUSTRY_PUBLIC_URL.replace(/\/$/, '')}/nexa/webhook`;
    await nexa.setWebhook(url, ['case.created', 'case.updated', 'case.routed', 'signal.created', 'post.created', 'feedback.received', 'recommendation.decided']);
    log('registered', { webhook: url });
  }
  await scan('startup');
  setInterval(() => scan('timer'), SCAN_SECONDS * 1000).unref();
});

process.on('SIGINT', () => server.close(() => process.exit(0)));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
