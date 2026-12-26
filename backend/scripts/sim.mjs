// Simulator CLI.
//   node scripts/sim.mjs load --scale city --days 30     full-scale simulated city + benchmark
//   node scripts/sim.mjs scenarios                        every problem template through all three levels
//   node scripts/sim.mjs clear                            remove every simulated row
import { one, pool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { runLoad, clearSimulation } from '../src/sim/load.js';
import { runScenario } from '../src/sim/scenario.js';
import { PLACES, TEMPLATES } from '../src/sim/catalog.js';

const args = process.argv.slice(2);
const cmd = args[0] ?? 'load';
const opt = (name, d) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : d; };
const pad = (s, n) => String(s).padEnd(n);

await migrate({ log: () => {} });
const admin = await one(`SELECT id FROM users WHERE role = 'ADMIN' ORDER BY created_at LIMIT 1`);
if (!admin && cmd !== 'clear') { console.error('No admin account. Start the server once (it creates one) or run the seed.'); await pool.end(); process.exit(1); }

try {
  if (cmd === 'clear') {
    console.log('removed', await clearSimulation());
  } else if (cmd === 'load') {
    const scale = opt('scale', 'city');
    const days = Number(opt('days', 30));
    let last = '';
    const { stats } = await runLoad({ scale, days, seed: Number(opt('seed', 7)) }, admin, {
      onProgress: (s) => { const line = `${s.phase}${s.incidentProgress ? ` ${s.incidentProgress}` : ''}`; if (line !== last) { process.stdout.write(`  · ${line}\n`); last = line; } },
    });
    console.log(`\n${stats.label} city, ${days} days — what was counted`);
    for (const [k, v, why] of stats.ledger) console.log(`  ${pad(k, 36)} ${pad(v, 9)} ${why}`);
    console.log('\nHow long each step took on this volume (ms)');
    for (const [k, v] of Object.entries({ ...stats.timings, ...stats.benchmark })) console.log(`  ${pad(k, 36)} ${v}`);
    console.log(`\nSupreme swept ${stats.sweep.rows} rows at ${stats.sweep.rowsPerSecond}/s, coverage ${Math.round(stats.sweep.coverage * 100)}%`);
    console.log(`Pulse: ${stats.pulse.voices7d} voices in 7 days, ${stats.pulse.peaks7d} peak(s) detected`);
    console.log('Industries:');
    for (const i of stats.industries) console.log(`  ${pad(i.industry, 16)} ${pad(i.trend, 12)} gap ${pad(i.gap, 5)} ${pad(i.gapLabel, 17)} open ${pad(i.openCases, 5)} orgs ${i.organisations}  recurring ${i.recurringPlaces}`);
  } else if (cmd === 'scenarios') {
    const outcomes = ['fixed', 'not_fixed', 'partly', 'open'];
    let failed = 0;
    for (const [i, t] of TEMPLATES.entries()) {
      const outcome = outcomes[i % outcomes.length];
      const r = await runScenario({ templateId: t.id, place: PLACES[i % PLACES.length].name, reporters: 8 + (i % 5) * 6, repeats: 3, bystanders: 5, likes: 20, outcome }, admin);
      const levels = new Set(r.trace.map((s) => s.lane));
      const ok = ['industry', 'supreme'].every((l) => levels.has(l)) && (outcome === 'open' || r.stats.case.status !== 'DETECTED');
      if (!ok) failed++;
      console.log(`  ${ok ? '✓' : '✗'} ${pad(t.id, 20)} ${pad(outcome, 10)} case #${pad(r.stats.case.caseNo, 5)} ${pad(r.stats.case.status, 18)} voices ${pad(r.stats.case.voices, 4)} steps ${r.trace.length}  ${r.stats.totalMs}ms`);
    }
    if (failed) process.exitCode = 1;
  } else {
    console.error(`unknown command ${cmd}`);
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
