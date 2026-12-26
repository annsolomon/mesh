// Starts one AI per level together, with prefixed logs: Supreme (L1), Industry (L2), organisation agent (L3).
// With NEXA_LLM=1 (or agents/llm-brain/.env present) the LLM brain starts first; NEXA_LLM_MOCK=1 adds a free stand-in provider.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const withBrain = process.env.NEXA_LLM === '1' || existsSync(here('llm-brain/.env'));
const procs = [];

function start(name, file) {
  const p = spawn(process.execPath, [here(file)], { stdio: ['ignore', 'pipe', 'pipe'] });
  const tag = (s) => s.toString().split('\n').filter(Boolean).forEach((l) => console.log(`[${name}] ${l}`));
  p.stdout.on('data', tag);
  p.stderr.on('data', tag);
  p.on('exit', (code) => { console.log(`[${name}] exited (${code}) — check agents/${file.split('/')[0]}/.env (run: npm run agents:setup)`); });
  procs.push(p);
}

const stop = () => { procs.forEach((p) => p.kill('SIGTERM')); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

if (process.env.NEXA_LLM_MOCK === '1') start('mock-llm', 'llm-brain/mock-provider.mjs');
if (withBrain) {
  start('llm-brain', 'llm-brain/server.mjs');
  await new Promise((r) => setTimeout(r, 1000));   // let the brain listen before the agents' first scan
}
start('supreme', 'supreme-adapter/server.mjs');
start('industry', 'industry-adapter/server.mjs');
start('org-agent', 'reference-agent/agent.mjs');
