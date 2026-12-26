// NEXA Supreme adapter — the bridge between NEXA and a system-wide ("Supreme") AI.
//
//   POST /nexa/ask       ← NEXA forwards "Ask Supreme" questions here (the app's query_url)
//                          body {question, context}; signed with x-nexa-signature-256
//                          reply {answer, sources[], confidence}
//   POST /nexa/webhook   ← every subscribed event (signed). Used to spot patterns and
//                          propose routing — as recommendations a human approves.
//   GET  /health         → sweep coverage and index sizes
//
// Level 1 ("goes through every bit"): a background sweep walks every resource NEXA exposes
// to Supreme (GET /graph/v1/sweep/*) end to end, keeps a compact index, and forwards each
// page to the brain. Routing is left to an Industry app when one is active for that industry.
//
// Plug-in point: SUPREME_BRAIN_URL. If set, questions, events and sweep pages are forwarded there
// with a grounded data snapshot; otherwise the adapter answers from NEXA data itself.
//   { kind: 'question', question, snapshot }          → { answer, sources[], confidence }
//   { kind: 'event', event }                          → fire-and-forget
//   { kind: 'sweep', resource, records, pass }        → fire-and-forget
//
// Run:  node agents/supreme-adapter/server.mjs     (reads agents/supreme-adapter/.env)
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { NexaClient, loadEnv, readBody, verifySignature } from '../sdk/nexa-client.mjs';

await loadEnv(fileURLToPath(new URL('.env', import.meta.url)));
const env = process.env;
const PORT = Number(env.SUPREME_PORT || 8788);
const log = (event, extra = {}) => console.log(JSON.stringify({ ts: new Date().toISOString(), agent: 'supreme', event, ...extra }));

const nexa = new NexaClient({ baseUrl: env.NEXA_BASE_URL || 'http://localhost:8080', clientId: env.NEXA_CLIENT_ID, clientSecret: env.NEXA_CLIENT_SECRET });
const me = await nexa.me();
if (me.app.kind !== 'SUPREME') throw new Error(`These credentials belong to a ${me.app.kind} app, not a Supreme app`);
log('connected', { app: me.app.name, scopes: me.grantedScopes });

const SWEEP_SECONDS = Number(env.SUPREME_SWEEP_SECONDS || 300);
const DEFER_TO_INDUSTRY = env.SUPREME_DEFER_TO_INDUSTRY !== '0';
const src = (type, id, label) => ({ type, id, label });
const lower = (s) => s.charAt(0) + s.slice(1).toLowerCase();

// ── the sweep: every resource, end to end ─────────────────────────────
const index = {
  resources: {},                 // resource → { rows, passes, lastPassAt }
  industryApps: new Set(),       // industries with an ACTIVE Industry app
  categories: {},                // case category → count
  statuses: {},                  // case status → count
  topics: {},                    // post topic → count
};
let manifest = null;
let sweeping = null;

function absorb(resource, rows) {
  if (resource === 'cases') for (const c of rows) {
    index.categories[c.category] = (index.categories[c.category] ?? 0) + 1;
    index.statuses[c.status] = (index.statuses[c.status] ?? 0) + 1;
  }
  if (resource === 'posts') for (const p of rows) index.topics[p.topic] = (index.topics[p.topic] ?? 0) + 1;
  // an Industry app only counts as covering routing if it is active and actually listening
  if (resource === 'agent_apps') for (const a of rows) if (a.kind === 'INDUSTRY' && a.status === 'ACTIVE' && a.has_webhook) index.industryApps.add(a.industry);
}

async function sweepAll(reason) {
  if (sweeping) return sweeping;
  sweeping = (async () => {
    const started = Date.now();
    try {
      const m = await nexa.sweepManifest();
      Object.assign(index, { categories: {}, statuses: {}, topics: {}, industryApps: new Set() });
      let total = 0;
      for (const { resource } of m.resources) {
        let rows = 0;
        for await (const page of nexa.sweep(resource, { limit: 500 })) {
          rows += page.data.length;
          absorb(resource, page.data);
          if (env.SUPREME_BRAIN_URL && page.data.length) {
            brain('sweep', { resource, records: page.data, pass: page.pass }).catch((e) => log('brain_sweep_failed', { resource, message: e.message }));
          }
        }
        index.resources[resource] = { rows, lastPassAt: new Date().toISOString() };
        total += rows;
      }
      manifest = await nexa.sweepManifest();
      log('swept', { reason, rows: total, resources: m.resources.length, coverage: manifest.coverage, ms: Date.now() - started });
    } catch (e) {
      log('sweep_failed', { message: e.message });
    } finally {
      sweeping = null;
    }
  })();
  return sweeping;
}
const voices = (n) => `${n} ${n === 1 ? 'voice' : 'voices'}`;

/** A compact, source-tagged snapshot of the system for grounding answers. */
async function snapshot() {
  const [overview, cases, responsiveness, pulse, entities, intelligence, sweep] = await Promise.all([
    nexa.systemOverview(), nexa.cases({ limit: 100 }), nexa.responsiveness(), nexa.pulse('24h'), nexa.entities(),
    nexa.intelligence({ industry: 'ALL' }), nexa.sweepManifest(),
  ]);
  return { overview, cases, responsiveness, pulse, entities, intelligence, sweep };
}

async function brain(kind, body) {
  const res = await fetch(env.SUPREME_BRAIN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind, ...body }),
    signal: AbortSignal.timeout(Number(env.SUPREME_BRAIN_TIMEOUT_MS || 15000)),
  });
  if (!res.ok) throw new Error(`brain HTTP ${res.status}`);
  return res.json();
}

/** Built-in grounded answers (used when no brain is connected, or it fails). */
async function answerFrom(q, s) {
  const text = q.toLowerCase();
  const o = s.overview;
  const open = s.cases.filter((c) => !['CLOSED', 'RESOLVED'].includes(c.status));
  if (/unrouted|unassigned|not routed/.test(text)) {
    const list = open.filter((c) => !c.entity);
    return {
      answer: list.length ? `${list.length} open case(s) are not routed: ${list.slice(0, 5).map((c) => `#${c.caseNo} ${c.title} (${voices(c.independentReports)})`).join('; ')}.` : 'Every open case is routed.',
      sources: list.slice(0, 20).map((c) => src('case', c.id, `Case #${c.caseNo}`)), confidence: 'HIGH',
    };
  }
  if (/reopen/.test(text)) {
    const list = s.cases.filter((c) => c.status === 'REOPENED');
    return { answer: list.length ? `${list.length} reopened: ${list.map((c) => `#${c.caseNo} ${c.title}`).join('; ')}.` : 'No case is currently reopened.', sources: list.map((c) => src('case', c.id, `Case #${c.caseNo}`)), confidence: 'HIGH' };
  }
  if (/unheard|no response|ignored|unresolved/.test(text)) {
    const u = s.responsiveness.unheard;
    return {
      answer: u.length ? `${u.length} case(s) still have no official response: ${u.slice(0, 5).map((c) => `#${c.case_no} ${c.title} (${voices(c.independent_reports)})`).join('; ')}. Overall response rate ${Math.round(s.responsiveness.responseRate * 100)}%.` : `Nothing is waiting for a first response. Response rate ${Math.round(s.responsiveness.responseRate * 100)}%.`,
      sources: [src('metric', 'responsiveness', 'Responsiveness'), ...u.map((c) => src('case', c.id, `Case #${c.case_no}`))], confidence: 'HIGH',
    };
  }
  if (/coverage|sweep|swept|every bit|everything|how much.*(seen|read)/.test(text)) {
    const m = s.sweep;
    const parts = m.resources.map((r) => `${r.resource.replace(/_/g, ' ')} ${r.total} (${r.completedPasses} pass${r.completedPasses === 1 ? '' : 'es'})`);
    return {
      answer: `${m.everyResourceSwept ? 'Every resource has been swept at least once' : 'The sweep has not finished every resource yet'} — coverage ${Math.round(m.coverage * 100)}%. ${parts.join(', ')}. `
        + `Never read, by rule: ${m.excluded.tables.map((t) => t.table).join(', ')} and private fields such as email and reporter identity.`,
      sources: [src('metric', 'sweep', 'Sweep manifest')], confidence: 'HIGH',
    };
  }
  if (/gap|opportunit|undersuppl|hotspot|cross.?industry|recurring|industr/.test(text)) {
    const x = s.intelligence;
    const gaps = x.industries.filter((i) => i.demandSupply.gapScore >= 0.4).sort((a, b) => b.demandSupply.gapScore - a.demandSupply.gapScore);
    const rising = x.industries.filter((i) => ['emerging', 'growing'].includes(i.trend));
    return {
      answer: [
        gaps.length ? `Undersupplied: ${gaps.slice(0, 4).map((g) => `${lower(g.industry)} (gap ${g.demandSupply.gapScore}, ${g.demandSupply.affected} people, ${g.demandSupply.organisations} org${g.demandSupply.organisations === 1 ? '' : 's'})`).join('; ')}.` : 'No industry is undersupplied.',
        rising.length ? `Rising: ${rising.map((r) => `${lower(r.industry)} (${r.trend})`).join(', ')}.` : 'No industry is rising.',
        x.crossIndustry.length ? `Cross-industry hotspots: ${x.crossIndustry.slice(0, 3).map((h) => `${h.place} (${Object.keys(h.industries).map(lower).join(' + ')})`).join('; ')} — co-occurrence, not a cause.` : null,
        x.industries.some((i) => i.recurringPlaces) ? `Recurring places: ${x.industries.filter((i) => i.recurringPlaces).map((i) => `${lower(i.industry)} ${i.recurringPlaces}`).join(', ')}.` : null,
      ].filter(Boolean).join(' '),
      sources: [src('metric', 'intelligence:ALL', 'Industry intelligence')], confidence: 'MEDIUM',
    };
  }
  if (/accountab|account|report|audit|brief|representative|councillor|ngo|compan/.test(text)) {
    const board = await nexa.accountability(30);
    const by = (st) => board.accounts.filter((a) => a.review.status === st);
    const failing = by('failing'); const attention = by('needs_attention');
    return {
      answer: `${board.accounts.length} accounts over 30 days: ${by('on_track').length} on track, ${attention.length} need attention, ${failing.length} failing, ${by('quiet').length} quiet. `
        + (failing.length || attention.length ? `Worst first: ${[...failing, ...attention].slice(0, 4).map((a) => `${a.name} (${a.review.findings[0] ?? a.review.status})`).join('; ')}. ` : '')
        + `${board.accounts.filter((a) => !a.last_report).length} account(s) have never sent a progress report.`,
      sources: [src('metric', 'accountability', 'Accountability board')], confidence: 'HIGH',
    };
  }
  if (/peak|spike|trend|today/.test(text)) {
    const p = s.pulse;
    const last = p.peaks.at(-1);
    return {
      answer: last
        ? `${voices(p.totals.voices)} in 24h. Latest peak: ${voices(last.voices)} vs baseline ${last.baseline}, driven by ${last.drivers.map((d) => `${d.topic.toLowerCase()}${d.place ? ` at ${d.place}` : ''}`).join(', ')}.`
        : `${voices(p.totals.voices)} in 24h and no statistically unusual peak.`,
      sources: [src('metric', 'pulse', 'Opinion pulse 24h'), ...p.peaks.map((pk) => src('peak', pk.bucket, 'Peak'))], confidence: p.totals.voices >= 20 ? 'MEDIUM' : 'LOW',
    };
  }
  return {
    answer: `Last 24h: ${o.posts_24h} posts, ${o.signals_24h} signals. ${o.open_cases} open cases (${o.unrouted_cases} not routed), ${o.pending_recommendations} AI recommendations awaiting a human. Ask about unrouted, unheard, reopened cases or peaks.`,
    sources: [src('metric', 'overview', 'System overview')], confidence: 'HIGH',
  };
}

async function ask(question) {
  const s = await snapshot();
  if (env.SUPREME_BRAIN_URL) {
    try {
      const r = await brain('question', { question, snapshot: s });
      if (typeof r?.answer === 'string') return { answer: r.answer, sources: Array.isArray(r.sources) ? r.sources : [], confidence: r.confidence ?? 'MEDIUM' };
    } catch (e) { log('brain_failed', { message: e.message }); }
  }
  return answerFrom(question, s);
}

// ── proactive: propose routing for unrouted cases (a human approves in the console) ──
const proposed = new Set();
async function proposeRouting(caseView) {
  if (caseView.entity_id || proposed.has(caseView.id)) return;
  if (!['HIGH', 'CRITICAL'].includes(caseView.severity) && caseView.independent_reports < 3) return;
  // Level 2 owns routing inside its industry; Supreme only covers industries with no Industry app.
  if (DEFER_TO_INDUSTRY && index.industryApps.has(caseView.category)) return;
  const detail = await nexa.case(caseView.id);
  if (detail.entity || detail.pendingRecommendations.some((p) => p.kind === 'ROUTE')) return;
  const intel = await nexa.intelligence({ industry: caseView.category });
  const best = intel.algorithms.routing.find((r) => r.case.id === caseView.id)?.candidates[0];
  if (!best) return;
  proposed.add(caseView.id);
  await nexa.recommend(caseView.id, {
    kind: 'ROUTE',
    summary: `Route "${caseView.title}" to ${best.name}`,
    reason: `${caseView.independent_reports} independent voice(s), severity ${caseView.severity}, category ${caseView.category}. Best match: ${best.why.join('; ')}.`,
    payload: { entityId: best.entityId },
    evidence: [{ type: 'case', id: caseView.id, voices: caseView.independent_reports }, { type: 'entity', id: best.entityId, score: best.score }],
    confidence: caseView.independent_reports >= 3 ? 'HIGH' : 'MEDIUM',
  });
  log('route_proposed', { caseId: caseView.id, entity: best.name });
}

const seen = new Set();
async function onEvent(evt) {
  if (seen.has(evt.id)) return;
  seen.add(evt.id);
  if (seen.size > 10000) seen.clear();
  if (env.SUPREME_BRAIN_URL) brain('event', { event: evt }).catch((e) => log('brain_event_failed', { message: e.message }));
  if (['case.created', 'case.updated'].includes(evt.event)) await proposeRouting(evt.data);
  // every account's progress report: the Supreme AI reviews it (the built-in rules already did)
  if (evt.event === 'report.submitted' && env.SUPREME_BRAIN_URL) {
    try {
      const report = (await nexa.reports(evt.data.entity_id)).find((r) => r.id === evt.data.id);
      if (report) {
        const review = await brain('review', { report, account: report.entity });
        if (review?.status) { await nexa.reviewReport(report.id, review); log('report_reviewed', { id: report.id, status: review.status }); }
      }
    } catch (e) { log('review_failed', { message: e.message }); }
  }
}

const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    return json(res, 200, { ok: true, app: me.app.name, sweep: manifest ? { coverage: manifest.coverage, everyResourceSwept: manifest.everyResourceSwept } : null, index: { ...index, industryApps: [...index.industryApps] } });
  }
  if (req.method !== 'POST' || !['/nexa/ask', '/nexa/webhook'].includes(req.url)) return json(res, 404, { error: 'not found' });
  let raw;
  try { raw = await readBody(req); } catch { return json(res, 413, { error: 'too large' }); }
  if (!verifySignature(raw, req.headers['x-nexa-signature-256'], env.NEXA_WEBHOOK_SECRET)) {
    log('bad_signature', { path: req.url });
    return json(res, 401, { error: 'bad signature' });
  }
  let body;
  try { body = JSON.parse(raw.toString('utf8')); } catch { return json(res, 400, { error: 'bad json' }); }

  if (req.url === '/nexa/ask') {
    try {
      const out = await ask(String(body.question ?? '').slice(0, 1000));
      log('answered', { sources: out.sources.length });
      return json(res, 200, out);
    } catch (e) {
      log('ask_failed', { message: e.message });
      return json(res, 502, { error: 'could not answer' });
    }
  }
  res.writeHead(204).end();
  try { await onEvent(body); } catch (e) { log('event_failed', { message: e.message }); }
});

server.on('error', (e) => {
  log('fatal', { message: e.code === 'EADDRINUSE' ? `port ${PORT} is already in use — is another copy running?` : e.message });
  process.exit(1);
});

server.listen(PORT, async () => {
  log('listening', { port: PORT });
  if (env.SUPREME_PUBLIC_URL) {
    const base = env.SUPREME_PUBLIC_URL.replace(/\/$/, '');
    await nexa.setWebhook(`${base}/nexa/webhook`, ['case.created', 'case.updated', 'case.routed', 'signal.created', 'feedback.received', 'recommendation.decided', 'report.submitted', 'post.mentioned'], `${base}/nexa/ask`);
    log('registered', { webhook: `${base}/nexa/webhook`, queryUrl: `${base}/nexa/ask` });
  }
  await sweepAll('startup');
  setInterval(() => sweepAll('timer'), SWEEP_SECONDS * 1000).unref();
});

process.on('SIGINT', () => server.close(() => process.exit(0)));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
