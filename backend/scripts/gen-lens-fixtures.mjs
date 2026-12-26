// Writes shared/lens-fixtures.json: sentences + the server's reading of each.
// The Android unit test (LensParityTest) asserts the on-device Lens agrees exactly.
import { readFileSync, writeFileSync } from 'node:fs';
import { analyze } from '../src/intelligence/lens.js';

const root = new URL('../../', import.meta.url);
const sentences = [
  'Water level rising fast at the lower crossing, trail flooded',
  'Bridge near Lower Crossing looks damaged after heavy rain',
  'Bus route 17 is blocked by flooding again, buses not running',
  'Sunrise from the ridge was incredible today',
  'Signboard missing at the western trail fork, people keep getting lost',
  'Huge pothole on the road outside the station. Bikes are falling!',
  'Why is the streetlight on 4th avenue still broken? please fix',
  'Is the bridge open today?',
  'Thank you, the new road is great',
  'Fire near the market, people are trapped, call an ambulance',
  'Garbage has not been collected for a week in our ward',
  'It would be nice to have more benches at the beach',
  'Doctor at the clinic was very helpful today',
  'Exam fees at the college went up again, this is unfair',
  'Power cut since morning and no update from the corporation',
  'Stray dogs chasing kids near the school, dangerous',
  'Anyone know a good cafe near the metro?',
  'Landslide on the ghat road, avoid travel tonight',
  'Vendors are overcharging tourists at the viewpoint',
  'lovely rain today',
  'Smoke everywhere, it is getting hard to breathe',
  'A really long sentence that keeps going and going without any punctuation at all so the title has to be shortened somewhere sensible',
  'Mosquitoes everywhere and two dengue cases on our street. Please send sanitation workers.',
  'Traffic signal light broken at the junction, accident risk',
];
const cases = sentences.map((text) => {
  const r = analyze(text);
  return { text, topic: r.topic, topics: r.topics, intent: r.intent, severity: r.severity, sentiment: r.sentiment, signalSuggested: r.signalSuggested, keywords: r.keywords, suggestedTitle: r.suggestedTitle };
});
const out = JSON.stringify({ engine: JSON.parse(readFileSync(new URL('shared/lens-lexicon.json', root), 'utf8')).version, cases }, null, 2) + '\n';
const file = new URL('shared/lens-fixtures.json', root);
if (process.argv.includes('--check')) {
  if (readFileSync(file, 'utf8') !== out) { console.error('lens-fixtures.json is stale. Run: npm run lexicon'); process.exit(1); }
  console.log('lens fixtures in sync');
} else {
  writeFileSync(file, out);
  console.log('wrote', file.pathname);
}
