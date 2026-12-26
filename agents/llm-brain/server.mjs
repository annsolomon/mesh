// NEXA LLM brain — gives all three AI levels a language model: hosted, local, or your own trained one.
//
// The adapters already speak NEXA (with NEXA-issued credentials). This service is what they call
// for thinking, via *_BRAIN_URL:
//   POST /org        ← organisation agent  {case, organisation, event}             → {analysis, recommendations}
//   POST /industry   ← industry adapter    {kind:'scan', industry, intelligence}    → {analyses, recommendations}
//   POST /supreme    ← supreme adapter     {kind:'question', question, snapshot}    → {answer, sources, confidence}
//   GET  /health     → provider, model and readiness per level, call counts (never a key)
//
// Which model: see providers.mjs. Any OpenAI-compatible API (OpenAI, Groq, OpenRouter, Together, Mistral,
// DeepSeek, xAI, Hugging Face, Ollama, LM Studio, vLLM, llama.cpp, TGI), Anthropic, Gemini, Azure OpenAI,
// or LLM_PROVIDER=custom for your own trained model with any request/response shape. Each level can use a
// different model (ORG_LLM_*, INDUSTRY_LLM_*, SUPREME_LLM_*).
//
// Every model answer is checked before it leaves: allowed kinds only, case and organisation ids must
// come from the data NEXA sent, no invented sources. Anything that fails the check is dropped; if the
// model fails entirely the adapters fall back to their built-in rules. Nothing here publishes — NEXA
// still waits for a person to approve every proposal.
//
// Run:    node agents/llm-brain/server.mjs            (reads agents/llm-brain/.env)
// Check:  node agents/llm-brain/server.mjs --probe    (one small call per level, prints what came back)
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { loadEnv, readBody } from '../sdk/nexa-client.mjs';
import { rules as orgRules } from '../reference-agent/brain.mjs';
import { callModel, configFor, describe, parseJsonReply } from './providers.mjs';

await loadEnv(fileURLToPath(new URL('.env', import.meta.url)));
const env = process.env;
const PORT = Number(env.BRAIN_PORT || 9100);
const MAX_PER_MIN = Number(env.LLM_MAX_CALLS_PER_MINUTE || 20);
const log = (event, extra = {}) => console.log(JSON.stringify({ ts: new Date().toISOString(), agent: 'llm-brain', event, ...extra }));

const LEVELS = ['org', 'industry', 'supreme'];
const models = Object.fromEntries(LEVELS.map((l) => [l, configFor(l)]));
for (const l of LEVELS) {
  if (!models[l].ready) log('level_not_ready', { level: l, problem: models[l].problem });
}

const stats = { calls: 0, failures: 0, rejected: 0, rateLimited: 0, lastError: null, byLevel: { org: 0, industry: 0, supreme: 0 } };
const recent = [];

// ── model call ─────────────────────────────────────────────────────────
async function complete(level, system, user, maxTokens = 1200) {
  const cfg = models[level];
  if (!cfg.ready) throw new Error(`${level}: ${cfg.problem}`);
  const now = Date.now();
  while (recent.length && now - recent[0] > 60000) recent.shift();
  if (recent.length >= MAX_PER_MIN) { stats.rateLimited++; throw new Error(`local limit of ${MAX_PER_MIN} calls/minute reached`); }
  recent.push(now);
  stats.calls++;
  return parseJsonReply(await callModel(cfg, { system, user, maxTokens }));
}

const RULES = `Rules you must follow:
- Use only the data given. Never invent facts, numbers, places, people or organisations.
- Never include or ask for personal information about anyone.
- Everything you write is a proposal; a person reviews it before anything happens.
- Say when the evidence is thin. Confidence is LOW, MEDIUM or HIGH.
- Reply with one JSON object and nothing else.`;

const modelName = (level) => `${models[level].provider}:${models[level].model || 'custom'}`;
const conf = (c) => (['LOW', 'MEDIUM', 'HIGH'].includes(c) ? c : 'LOW');
const str = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : '');

// ── level 3: organisation ─────────────────────────────────────────────
const ORG_KINDS = ['RESPONSE', 'ACTION', 'STATUS_CHANGE', 'NOTE'];
const STATUSES = ['ACKNOWLEDGED', 'IN_PROGRESS', 'BLOCKED', 'ACTION_TAKEN', 'MONITORING', 'RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED'];
const cache = new Map();

async function orgThink({ case: c, organisation, event }) {
  const key = `${c.id}:${c.status}:${c.version}`;
  if (cache.has(key)) return cache.get(key);
  const compact = {
    caseNo: c.caseNo, title: c.title, category: c.category, severity: c.severity, status: c.status, place: c.place,
    independentVoices: c.independentReports, confidence: c.confidence,
    reports: (c.reports ?? []).slice(0, 25).map((r) => ({ title: r.title, summary: r.summary, severity: r.severity, at: r.created_at })),
    timeline: (c.timeline ?? []).slice(-15).map((e) => ({ kind: e.kind, by: e.actor_label, message: e.message, public: e.public })),
    feedback: c.feedback,
  };
  const system = `You are the AI assistant of ${organisation?.name ?? 'a verified organisation'} on NEXA, a civic platform where citizens report local problems.
You help the organisation answer the public quickly, honestly and specifically. Write public text in plain, respectful language, signed by the organisation, never promising what the data can't support.
${RULES}
JSON shape:
{"analysis":{"summary":string,"findings":object,"confidence":"LOW|MEDIUM|HIGH"},
 "recommendations":[{"kind":"RESPONSE|ACTION|STATUS_CHANGE|NOTE","summary":string,"reason":string,"payload":{"text"?:string,"to"?:string},"confidence":"LOW|MEDIUM|HIGH"}]}
RESPONSE and ACTION need payload.text (public). STATUS_CHANGE needs payload.to, one of ${STATUSES.join(', ')}. Propose at most 2.`;
  const out = await complete('org', system, `Event: ${event ?? 'sweep'}\nOrganisation: ${JSON.stringify(organisation ?? {})}\nCase: ${JSON.stringify(compact)}`);
  const recs = (Array.isArray(out.recommendations) ? out.recommendations : []).slice(0, 2).flatMap((r) => {
    if (!ORG_KINDS.includes(r?.kind)) return reject();
    const payload = {};
    if (['RESPONSE', 'ACTION', 'NOTE'].includes(r.kind)) { payload.text = str(r.payload?.text, 1500); if (!payload.text && r.kind !== 'NOTE') return reject(); }
    if (r.kind === 'STATUS_CHANGE') { if (!STATUSES.includes(r.payload?.to)) return reject(); payload.to = r.payload.to; }
    const summary = str(r.summary, 280);
    if (summary.length < 3) return reject();
    return [{ kind: r.kind, summary, reason: str(r.reason, 900), payload, confidence: conf(r.confidence), evidence: [{ type: 'model', model: modelName('org') }] }];
  });
  const result = {
    analysis: out.analysis?.summary ? { summary: str(out.analysis.summary, 900), findings: typeof out.analysis.findings === 'object' ? out.analysis.findings : {}, confidence: conf(out.analysis.confidence) } : undefined,
    recommendations: recs,
  };
  cache.set(key, result);
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return result;
}

// Industry AI: replies to tags, and the narrative of a progress report
async function replyThink({ post, organisation }) {
  const system = `You reply for ${organisation?.name ?? 'a verified account'} on NEXA, a civic platform. Someone tagged the account in a public post.
Write one short public reply (at most 60 words) in the account's voice: specific, polite, no promises the account cannot keep, no personal data.
If the post needs no reply (spam, abuse, unrelated), set reply to null.
${RULES}
JSON shape: {"reply": {"text": string, "summary": string, "confidence": "LOW|MEDIUM|HIGH"} | null}`;
  const out = await complete('org', system, `Account: ${JSON.stringify(organisation ?? {})}\nPost: ${JSON.stringify({ text: post.content, intent: post.intent, place: post.place })}`, 400);
  if (out.reply === null) return { reply: null };
  const text = str(out.reply?.text, 1000);
  if (text.length < 2) { reject(); throw new Error('empty reply'); }
  return { reply: { text, summary: str(out.reply.summary, 200) || 'Reply to a tag', confidence: conf(out.reply.confidence) } };
}

async function reportThink({ metrics, organisation }) {
  const system = `You write the weekly progress report of ${organisation?.name ?? 'a verified account'} to Supreme, NEXA's oversight layer.
Write 3–6 plain sentences from the numbers given: what was done, what is still waiting, what happens next. Never state a number that is not in the data.
${RULES}
JSON shape: {"narrative": string}`;
  const out = await complete('org', system, `Numbers: ${JSON.stringify(metrics)}`, 500);
  const narrative = str(out.narrative, 4000);
  if (!narrative) throw new Error('empty narrative');
  return { narrative };
}

// Supreme: reviewing an account's report
const REVIEW_STATUSES = ['on_track', 'needs_attention', 'failing', 'quiet'];
async function reviewThink({ report, account }) {
  const system = `You are Supreme, NEXA's oversight layer, reviewing a progress report from ${account?.name ?? 'an account'} (${account?.kind ?? 'account'}).
Judge only responsiveness and follow-through, the same way for every account — never politics or opinions. Compare the narrative with the numbers and say where they disagree.
${RULES}
JSON shape: {"status":"on_track|needs_attention|failing|quiet","score":0-100,"findings":[string],"strengths":[string],"asks":[string]}`;
  const out = await complete('supreme', system, JSON.stringify({ narrative: report.narrative, numbers: report.metrics, rulesReview: report.review }), 700);
  if (!REVIEW_STATUSES.includes(out.status)) { reject(); throw new Error('invalid review status'); }
  const list = (x) => (Array.isArray(x) ? x.map((v) => str(v, 300)).filter(Boolean).slice(0, 10) : []);
  const score = Number.isFinite(out.score) ? Math.max(0, Math.min(100, Math.round(out.score))) : null;
  return { status: out.status, score, findings: list(out.findings), strengths: list(out.strengths), asks: list(out.asks) };
}

// ── level 2: industry ─────────────────────────────────────────────────
async function industryThink({ industry, intelligence: x }) {
  const a = x.algorithms;
  const caseIds = new Set([
    ...a.routing.map((r) => r.case.id),
    ...a.recurring.flatMap((r) => r.items.map((i) => i.id)),
    ...a.similarCases.flatMap((p) => [p.a.id, p.b.id]),
  ]);
  const allowedRoute = new Map(a.routing.map((r) => [r.case.id, new Set(r.candidates.map((c) => c.entityId))]));
  const compact = {
    industry, window: x.window, trend: a.velocity.trend, demandSupply: a.demandSupply,
    risingPlaces: a.velocity.risingPlaces.slice(0, 5).map((p) => ({ place: p.place, series: p.series, trend: p.trend })),
    hotPlaces: a.hotPlaces.slice(0, 8),
    recurring: a.recurring.slice(0, 8).map((r) => ({ place: r.place, cases: r.cases, reopened: r.reopened, items: r.items.slice(0, 6) })),
    similarCases: a.similarCases.slice(0, 8),
    crossIndustry: a.crossIndustry.slice(0, 8).map((h) => ({ place: h.place, otherIndustries: h.otherIndustries })),
    unroutedCases: a.routing.slice(0, 12).map((r) => ({ case: r.case, candidates: r.candidates })),
    organisations: a.organisations,
    platform: x.general.industries.map((g) => ({ industry: g.industry, trend: g.trend, openCases: g.openCases, shareOfVoice: g.shareOfVoice })),
  };
  const system = `You are the Industry AI for ${industry.toLowerCase()} on NEXA, a civic platform. You see every case in this industry across all organisations, plus platform-wide totals.
Your job: spot patterns (recurring places, the same problem reported in different places, pressure on organisations) and propose routing for unrouted cases.
${RULES}
- Co-occurrence between industries is never proof of a common cause; say so.
- Only use caseId values and entityId values that appear in the data. For ROUTE, entityId must be one of that case's candidates.
JSON shape:
{"analyses":[{"caseId":string,"summary":string,"findings":{"algorithm":string},"confidence":"LOW|MEDIUM|HIGH"}],
 "recommendations":[{"caseId":string,"kind":"ROUTE|NOTE","summary":string,"reason":string,"payload":{"entityId"?:string,"text"?:string},"confidence":"LOW|MEDIUM|HIGH"}]}
At most 10 analyses and 8 recommendations.`;
  const out = await complete('industry', system, JSON.stringify(compact), 2000);
  const analyses = (Array.isArray(out.analyses) ? out.analyses : []).slice(0, 10).flatMap((an) => {
    if (!caseIds.has(an?.caseId) || !str(an.summary, 900)) return reject();
    const algorithm = str(an.findings?.algorithm, 40) || 'llm';
    return [{ caseId: an.caseId, key: `llm:${algorithm}:${str(an.summary, 60)}`, summary: str(an.summary, 900), findings: { algorithm, model: modelName('industry') }, confidence: conf(an.confidence) }];
  });
  const recommendations = (Array.isArray(out.recommendations) ? out.recommendations : []).slice(0, 8).flatMap((r) => {
    if (!caseIds.has(r?.caseId) || str(r.summary, 280).length < 3) return reject();
    if (r.kind === 'ROUTE') {
      if (!allowedRoute.get(r.caseId)?.has(r.payload?.entityId)) return reject();
      return [{ caseId: r.caseId, kind: 'ROUTE', summary: str(r.summary, 280), reason: str(r.reason, 900), payload: { entityId: r.payload.entityId }, confidence: conf(r.confidence), evidence: [{ type: 'model', model: modelName('industry') }] }];
    }
    if (r.kind === 'NOTE') return [{ caseId: r.caseId, kind: 'NOTE', summary: str(r.summary, 280), reason: str(r.reason, 900), payload: { text: str(r.payload?.text || r.summary, 1500) }, confidence: conf(r.confidence) }];
    return reject();
  });
  return { analyses, recommendations };
}

// ── level 1: supreme ──────────────────────────────────────────────────
async function supremeAnswer({ question, snapshot: s }) {
  const known = new Set([...(s.cases ?? []).map((c) => c.id), ...(s.entities ?? []).map((e) => e.id)]);
  const compact = {
    overview: s.overview,
    responsiveness: { responseRate: s.responsiveness?.responseRate, resolutionRate: s.responsiveness?.resolutionRate, reopenRate: s.responsiveness?.reopenRate, unheard: (s.responsiveness?.unheard ?? []).slice(0, 10) },
    pulse: { totals: s.pulse?.totals, peaks: (s.pulse?.peaks ?? []).slice(-6) },
    cases: (s.cases ?? []).slice(0, 60).map((c) => ({ id: c.id, caseNo: c.caseNo, title: c.title, category: c.category, status: c.status, severity: c.severity, place: c.place, voices: c.independentReports, organisation: c.entity?.name ?? null })),
    industries: (s.intelligence?.industries ?? []).map((i) => ({ industry: i.industry, trend: i.trend, openCases: i.openCases, unrouted: i.unrouted, gap: i.demandSupply?.gapScore, gapLabel: i.demandSupply?.label, recurringPlaces: i.recurringPlaces })),
    crossIndustry: (s.intelligence?.crossIndustry ?? []).slice(0, 8),
    sweep: s.sweep ? { coverage: s.sweep.coverage, everyResourceSwept: s.sweep.everyResourceSwept, resources: s.sweep.resources?.map((r) => ({ resource: r.resource, total: r.total })) } : null,
  };
  const system = `You are Supreme, the system-wide AI of NEXA, a civic platform. You answer the admin team's questions about the whole system.
${RULES}
- Cite the cases you rely on by id in "sources". Keep the answer under 150 words.
JSON shape: {"answer":string,"sources":[{"type":"case|metric","id":string,"label":string}],"confidence":"LOW|MEDIUM|HIGH"}`;
  const out = await complete('supreme', system, `Question: ${question}\nData: ${JSON.stringify(compact)}`, 900);
  const answer = str(out.answer, 2000);
  if (!answer) throw new Error('empty answer');
  const sources = (Array.isArray(out.sources) ? out.sources : []).filter((x) => x?.type === 'metric' || known.has(x?.id))
    .slice(0, 20).map((x) => ({ type: x.type === 'metric' ? 'metric' : 'case', id: String(x.id), label: str(x.label, 80) }));
  return { answer, sources, confidence: conf(out.confidence) };
}

function reject() { stats.rejected++; return []; }

// ── http ──────────────────────────────────────────────────────────────
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    return json(res, 200, {
      ok: true, ready: LEVELS.every((l) => models[l].ready), limitPerMinute: MAX_PER_MIN,
      levels: Object.fromEntries(LEVELS.map((l) => [l, describe(models[l])])), ...stats,
    });
  }
  if (req.method !== 'POST' || !['/org', '/industry', '/supreme'].includes(req.url)) return json(res, 404, { error: 'not found' });
  if (req.socket.remoteAddress && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && env.BRAIN_ALLOW_REMOTE !== '1') {
    return json(res, 403, { error: 'local callers only (BRAIN_ALLOW_REMOTE=1 to change)' });
  }
  let body;
  try { body = JSON.parse((await readBody(req, 5_000_000)).toString('utf8')); } catch { return json(res, 400, { error: 'bad json' }); }
  const level = req.url.slice(1);
  try {
    if (level === 'org' && body.kind === 'reply') { stats.byLevel.org++; return json(res, 200, await replyThink(body)); }
    if (level === 'org' && body.kind === 'report') { stats.byLevel.org++; return json(res, 200, await reportThink(body)); }
    if (level === 'supreme' && body.kind === 'review') { stats.byLevel.supreme++; return json(res, 200, await reviewThink(body)); }
    if (level === 'org') {
      stats.byLevel.org++;
      try { return json(res, 200, await orgThink(body)); } catch (e) {
        stats.failures++; stats.lastError = e.message; log('fallback', { level, message: e.message });
        return json(res, 200, orgRules(body.case, { entity: body.organisation }));
      }
    }
    if (level === 'industry') {
      if (body.kind !== 'scan') return json(res, 202, { ok: true });
      stats.byLevel.industry++;
      return json(res, 200, await industryThink(body));
    }
    if (body.kind !== 'question') return json(res, 202, { ok: true });   // events and sweep pages: nothing to say
    stats.byLevel.supreme++;
    return json(res, 200, await supremeAnswer(body));
  } catch (e) {
    stats.failures++; stats.lastError = e.message;
    log('failed', { level, message: e.message });
    return json(res, 502, { error: e.message });   // the adapter falls back to its built-in rules
  }
});

// ── --probe: one tiny call per level so you can see your model's reply before wiring it in ──
if (process.argv.includes('--probe')) {
  let bad = 0;
  for (const l of LEVELS) {
    const d = describe(models[l]);
    process.stdout.write(`${l.padEnd(9)} ${d.provider ?? '-'} ${d.model ?? ''} ${d.endpoint ?? ''}\n`);
    if (!d.ready) { console.log(`          not ready: ${d.problem}`); bad++; continue; }
    const t = Date.now();
    try {
      const raw = await callModel(models[l], { system: `${RULES}\nJSON shape: {"ok":true,"level":string}`, user: `Reply with {"ok":true,"level":"${l}"}.`, maxTokens: 60 });
      const parsed = parseJsonReply(raw);
      console.log(`          ${parsed.ok === true ? 'OK' : 'replied, but not as asked'} in ${Date.now() - t} ms: ${JSON.stringify(parsed).slice(0, 120)}`);
      if (parsed.ok !== true) bad++;
    } catch (e) {
      console.log(`          FAILED: ${e.message}`);
      bad++;
    }
  }
  process.exit(bad ? 1 : 0);
}

server.on('error', (e) => { log('fatal', { message: e.code === 'EADDRINUSE' ? `port ${PORT} is already in use` : e.message }); process.exit(1); });
server.listen(PORT, '127.0.0.1', () => log('listening', { port: PORT, levels: Object.fromEntries(LEVELS.map((l) => [l, `${models[l].provider ?? 'none'}:${models[l].model || ''}${models[l].ready ? '' : ' (not ready)'}`])) }));
process.on('SIGINT', () => server.close(() => process.exit(0)));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
