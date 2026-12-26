// Creates one app per level and writes their credentials into agents/*/.env. Local/Codespaces demo only.
//   L1 Supreme adapter (admin) · L2 Industry adapter for INFRASTRUCTURE (admin) · L3 reference agent (demo infrastructure org)
//   node agents/demo/setup.mjs [baseUrl]
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const base = (process.argv[2] || process.env.NEXA_BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const call = async (method, path, body, token) => {
  const r = await fetch(`${base}/api/v1${path}`, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json();
  if (!j.success) throw new Error(`${path}: ${j.error?.message}`);
  return j.data;
};

const admin = (await call('POST', '/auth/login', { login: process.env.ADMIN_EMAIL || 'admin@nexa.local', password: process.env.ADMIN_PASSWORD || 'nexa-admin-123' })).accessToken;
const org = (await call('POST', '/auth/login', { login: 'infra_ops', password: 'nexa-demo-123' })).accessToken;
// Revoke apps from earlier demo runs so only one Supreme adapter / agent owns each local URL.
const demoName = /^(Supreme adapter|Industry adapter|Reference agent|E2E )/;
const existing = await call('GET', '/admin/supreme-apps', undefined, admin);
for (const a of [...existing.items, ...existing.industryApps]) {
  if (demoName.test(a.name) && a.status !== 'REVOKED') await call('PATCH', `/admin/supreme-apps/${a.id}`, { status: 'REVOKED' }, admin);
}
for (const a of (await call('GET', '/verified/agent-apps', undefined, org)).items) {
  if (demoName.test(a.name) && a.status !== 'REVOKED') await call('PATCH', `/verified/agent-apps/${a.id}`, { status: 'REVOKED' }, org);
}
const stamp = new Date().toISOString().slice(0, 16);
const supreme = await call('POST', '/admin/supreme-apps', { name: `Supreme adapter (${stamp})` }, admin);
const industry = await call('POST', '/admin/industry-apps', { name: `Industry adapter · infrastructure (${stamp})`, industry: 'INFRASTRUCTURE' }, admin);
const agent = await call('POST', '/verified/agent-apps', { name: `Reference agent (${stamp})` }, org);

const env = (c, extra) => [
  `NEXA_BASE_URL=${base}`, `NEXA_CLIENT_ID=${c.clientId}`, `NEXA_CLIENT_SECRET=${c.clientSecret}`, `NEXA_WEBHOOK_SECRET=${c.webhookSecret}`, ...extra, '',
].join('\n');
const dir = (p) => fileURLToPath(new URL(p, import.meta.url));
// NEXA_LLM=1 (./nexa.sh --llm) points every level at the LLM brain on :9100
const llm = process.env.NEXA_LLM === '1';
const brainUrl = (path, name) => (llm ? [`${name}=http://127.0.0.1:9100/${path}`] : []);
writeFileSync(dir('../supreme-adapter/.env'), env(supreme.credentials, ['SUPREME_PUBLIC_URL=http://localhost:8788', 'SUPREME_PORT=8788', ...brainUrl('supreme', 'SUPREME_BRAIN_URL'), ...(llm ? ['SUPREME_BRAIN_TIMEOUT_MS=50000'] : [])]), { mode: 0o600 });
writeFileSync(dir('../industry-adapter/.env'), env(industry.credentials, ['INDUSTRY_PUBLIC_URL=http://localhost:8789', 'INDUSTRY_PORT=8789', 'INDUSTRY_SCAN_SECONDS=20', ...brainUrl('industry', 'INDUSTRY_BRAIN_URL'), ...(llm ? ['INDUSTRY_BRAIN_TIMEOUT_MS=60000', 'INDUSTRY_MODEL_NAME=llm-brain'] : [])]), { mode: 0o600 });
writeFileSync(dir('../reference-agent/.env'), env(agent.credentials, ['AGENT_PUBLIC_URL=http://localhost:8787', 'AGENT_PORT=8787', 'AGENT_SWEEP_SECONDS=60', ...brainUrl('org', 'AGENT_BRAIN_URL'), ...(llm ? ['AGENT_MODEL_NAME=llm-brain'] : [])]), { mode: 0o600 });
if (llm) console.log('All three levels will think with the LLM brain (agents/llm-brain).');
console.log('Wrote agents/supreme-adapter/.env, agents/industry-adapter/.env and agents/reference-agent/.env');
console.log('Next: npm run agents   (from backend/)   then   npm run demo:loop');
