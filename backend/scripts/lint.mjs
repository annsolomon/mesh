// Zero-dependency lint: every JS module must parse, and a few repo rules are enforced.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const roots = ['src', 'scripts', 'test', '../agents'];
const files = [];
const walk = (d) => {
  for (const f of readdirSync(d)) {
    if (f === 'node_modules' || f.startsWith('.')) continue;
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(m?js)$/.test(f)) files.push(p);
  }
};
for (const r of roots) { try { walk(r); } catch { /* optional root */ } }

let failed = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) { failed++; console.error(`✗ syntax ${f}\n${r.stderr}`); }
  const src = readFileSync(f, 'utf8');
  if (/console\.log\([^)]*(password|secret|token)/i.test(src) && !f.includes('seed') && !f.includes('agents')) {
    failed++; console.error(`✗ ${f}: possible secret logged via console.log`);
  }
  if (f.startsWith('src') && /\bWalkie\b/i.test(src)) { failed++; console.error(`✗ ${f}: Walkie is out of scope`); }
}
// Console modules are browser ES modules: check them as .mjs so syntax errors are never missed.
const consoleDir = '../console/public';
const tmp = mkdtempSync(join(tmpdir(), 'nexa-lint-'));
let consoleFiles = 0;
try {
  for (const f of readdirSync(consoleDir).filter((x) => x.endsWith('.js'))) {
    consoleFiles++;
    const copy = join(tmp, f.replace(/\.js$/, '.mjs'));
    copyFileSync(join(consoleDir, f), copy);
    const r = spawnSync(process.execPath, ['--check', copy], { encoding: 'utf8' });
    if (r.status !== 0) { failed++; console.error(`✗ syntax ${join(consoleDir, f)}\n${r.stderr}`); }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`${files.length + consoleFiles} files checked, ${failed} problem(s)`);
process.exit(failed ? 1 : 0);
