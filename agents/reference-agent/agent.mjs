// NEXA reference Industry AI — one per account (company, NGO, government office, representative).
//   • cases matched to the account: internal analysis + a drafted public response
//   • posts that tag the account: a drafted public reply
//   • progress reports to Supreme on a schedule, and whenever a Supreme brief asks for one
//   • reads everything through the Graph API (no reporter identities are ever included)
//   • a person approves in the console, unless the account turned on autopublish
//
// Run:  node agents/reference-agent/agent.mjs        (reads agents/reference-agent/.env if present)
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { NexaClient, loadEnv, readBody, verifySignature } from '../sdk/nexa-client.mjs';
import { think, thinkReply, thinkReport } from './brain.mjs';

await loadEnv(fileURLToPath(new URL('.env', import.meta.url)));
const env = process.env;
const PORT = Number(env.AGENT_PORT || 8787);
const log = (event, extra = {}) => console.log(JSON.stringify({ ts: new Date().toISOString(), agent: 'reference', event, ...extra }));

const nexa = new NexaClient({ baseUrl: env.NEXA_BASE_URL || 'http://localhost:8080', clientId: env.NEXA_CLIENT_ID, clientSecret: env.NEXA_CLIENT_SECRET });
const me = await nexa.me();
if (me.app.kind !== 'AGENT') throw new Error(`These credentials belong to a ${me.app.kind} app, not an account's Industry AI`);
const can = (scope) => me.grantedScopes.includes(scope);
log('connected', { app: me.app.name, entity: me.entity?.name, scopes: me.grantedScopes });

const seenEvents = new Set();
const handled = new Map();   // caseId → status we last acted on (avoid duplicate drafts)

async function handleCase(caseId, event) {
  const c = await nexa.case(caseId);
  if (handled.get(caseId) === `${c.status}:${c.version}`) return;
  handled.set(caseId, `${c.status}:${c.version}`);
  const mine = (await nexa.myRecommendations()).filter((r) => r.caseId === caseId && r.status === 'PENDING');
  const result = await think(c, { entity: me.entity, event });
  if (result.analysis?.summary) {
    await nexa.analyze(caseId, { ...result.analysis, model: env.AGENT_MODEL_NAME || 'nexa-reference-rules' });
  }
  for (const rec of result.recommendations ?? []) {
    if (mine.some((m) => m.kind === rec.kind)) continue;   // one pending draft per kind is enough
    const r = await nexa.recommend(caseId, rec);
    log('recommended', { caseId, kind: rec.kind, id: r.id });
  }
}

const replied = new Set();
async function handleTag(post) {
  if (replied.has(post.post_id)) return;
  replied.add(post.post_id);
  const pending = (await nexa.myRecommendations()).some((r) => r.kind === 'REPLY' && r.postId === post.post_id);
  if (pending) return;
  const reply = await thinkReply(post, { entity: me.entity });
  if (!reply?.text) return;
  const r = await nexa.proposeReply(post.post_id, reply);
  log('reply_drafted', { postId: post.post_id, status: r.data?.status, note: r.note });
}

async function report(reason) {
  if (!can('reports:write')) return;
  try {
    const last = (await nexa.reports())[0];
    if (reason !== 'asked' && last && Date.now() - new Date(last.createdAt) < REPORT_HOURS * 3600e3) return;
    const days = Math.max(1, Math.round(REPORT_HOURS / 24));
    // the narrative is written from the same numbers NEXA will attach
    const { metrics } = await nexa.reportPreview(days);
    const narrative = await thinkReport(metrics, { entity: me.entity });
    const r = await nexa.submitReport({ days, narrative });
    log('report_sent', { reason, status: r.review?.status, score: r.review?.score });
  } catch (e) { log('report_failed', { message: e.message }); }
}

async function onEvent(evt) {
  if (seenEvents.has(evt.id)) return;
  seenEvents.add(evt.id);
  if (seenEvents.size > 5000) seenEvents.clear();
  log('event', { type: evt.event, id: evt.id });
  const d = evt.data ?? {};
  if (evt.event === 'case.routed' || evt.event === 'case.updated') {
    if (d.entity_id && d.entity_id === me.entity?.id && ['ROUTED', 'REOPENED'].includes(d.status)) await handleCase(d.id, evt.event);
  }
  if (evt.event === 'post.mentioned' && d.entity_id === me.entity?.id) {
    await handleTag({ post_id: d.post_id, content: d.content, intent: d.intent, place: d.place, signal_suggested: ['COMPLAINT', 'REQUEST', 'WARNING'].includes(d.intent) });
  }
  if (evt.event === 'brief.created' && d.entity_id === me.entity?.id) {
    const brief = (await nexa.briefs()).find((b) => b.id === d.id);
    log('brief_received', { summary: brief?.summary });
    if (brief?.content?.asks?.some((a) => /progress report/i.test(a))) await report('asked');
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') return res.end(JSON.stringify({ ok: true, app: me.app.name }));
  if (req.method !== 'POST' || req.url !== '/nexa/webhook') { res.statusCode = 404; return res.end(); }
  let raw;
  try { raw = await readBody(req); } catch { res.statusCode = 413; return res.end(); }
  if (!verifySignature(raw, req.headers['x-nexa-signature-256'], env.NEXA_WEBHOOK_SECRET)) {
    log('bad_signature');
    res.statusCode = 401;
    return res.end();
  }
  res.statusCode = 204;
  res.end();   // acknowledge fast; work happens after
  try { await onEvent(JSON.parse(raw.toString('utf8'))); } catch (e) { log('error', { message: e.message }); }
});

server.on('error', (e) => {
  log('fatal', { message: e.code === 'EADDRINUSE' ? `port ${PORT} is already in use — is another copy running?` : e.message });
  process.exit(1);
});

server.listen(PORT, async () => {
  log('listening', { port: PORT });
  if (env.AGENT_PUBLIC_URL) {
    await nexa.setWebhook(`${env.AGENT_PUBLIC_URL.replace(/\/$/, '')}/nexa/webhook`,
      ['case.routed', 'case.updated', 'signal.created', 'post.mentioned', 'brief.created', 'report.reviewed', 'survey.response']);
    log('webhook_registered', { url: env.AGENT_PUBLIC_URL });
  }
});

// Safety net: webhooks can be missed while the agent is down, so sweep routed cases periodically.
async function sweep() {
  try {
    for (const c of await nexa.cases({ limit: 50 })) {
      if (['ROUTED', 'REOPENED'].includes(c.status)) await handleCase(c.id, 'sweep');
    }
    if (can('mentions:read')) for (const t of await nexa.mentions('open')) await handleTag(t);
    await report('schedule');
  } catch (e) { log('sweep_failed', { message: e.message }); }
}
const every = Number(env.AGENT_SWEEP_SECONDS || 120);
const REPORT_HOURS = Number(env.AGENT_REPORT_HOURS || 168);   // one progress report a week by default
if (every > 0) { sweep(); setInterval(sweep, every * 1000).unref(); }

process.on('SIGINT', () => server.close(() => process.exit(0)));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
