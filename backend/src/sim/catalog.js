// Simulation catalog — the made-up-but-plausible world the simulator writes into NEXA.
// Every text here is run through the real Lens classifier; test/sim.test.js checks each
// template lands in its own industry so the simulation exercises the real pipeline.

/** Deterministic PRNG (mulberry32) so a seed always produces the same city. */
export function rng(seed = 42) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const r = {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    chance: (p) => next() < p,
    /** Heavy-tailed count: most problems have a few voices, a handful have hundreds. */
    pareto: (min, max, alpha = 1.3) => Math.min(max, Math.floor(min / (1 - next()) ** (1 / alpha))),
    weighted: (entries) => {
      const total = entries.reduce((s, [, w]) => s + w, 0);
      let x = next() * total;
      for (const [v, w] of entries) { x -= w; if (x <= 0) return v; }
      return entries.at(-1)[0];
    },
    jitterKm: (lat, lng, km) => {
      const d = km / 111;
      return { lat: lat + (next() - 0.5) * 2 * d, lng: lng + (next() - 0.5) * 2 * d };
    },
  };
  return r;
}

// Districts of a simulated metro (coordinates around Chennai; all activity is simulated).
export const PLACES = [
  { name: 'Anna Nagar', lat: 13.085, lng: 80.210, district: 'north' },
  { name: 'Perambur', lat: 13.118, lng: 80.233, district: 'north' },
  { name: 'Royapuram', lat: 13.114, lng: 80.294, district: 'north' },
  { name: 'Egmore', lat: 13.073, lng: 80.261, district: 'central' },
  { name: 'T. Nagar', lat: 13.041, lng: 80.234, district: 'central' },
  { name: 'Mylapore', lat: 13.034, lng: 80.269, district: 'central' },
  { name: 'Guindy', lat: 13.007, lng: 80.221, district: 'south' },
  { name: 'Adyar', lat: 13.006, lng: 80.257, district: 'south' },
  { name: 'Velachery', lat: 12.980, lng: 80.221, district: 'south' },
  { name: 'Porur', lat: 13.038, lng: 80.157, district: 'west' },
  { name: 'Tambaram', lat: 12.925, lng: 80.118, district: 'west' },
  { name: 'Sholinganallur', lat: 12.901, lng: 80.228, district: 'south' },
  { name: 'Marina Beach', lat: 13.050, lng: 80.282, district: 'central' },
  { name: 'Ambattur', lat: 13.114, lng: 80.154, district: 'west' },
];
export const DISTRICTS = {
  north: 'Anna Nagar, Perambur, Royapuram',
  central: 'Egmore, T. Nagar, Mylapore, Marina Beach',
  south: 'Guindy, Adyar, Velachery, Sholinganallur',
  west: 'Porur, Tambaram, Ambattur',
};

// Problem templates. `posts` are what citizens write; `{place}` is filled in.
export const TEMPLATES = [
  { id: 'infra-pothole', industry: 'INFRASTRUCTURE', severity: 'MODERATE', title: 'Deep potholes on the main road',
    posts: ['Deep potholes on the main road near {place} again, two-wheelers are skidding', 'The road at {place} is full of potholes again, please fix it', 'Pothole near {place} is still not fixed, please help'] },
  { id: 'infra-drain', industry: 'INFRASTRUCTURE', severity: 'HIGH', title: 'Sewage overflowing from open drain',
    posts: ['Sewage overflowing from the drain at {place}, the smell is terrible', 'Open drain at {place} is blocked and sewage is on the road', 'Drainage at {place} broken for a week, please fix'] },
  { id: 'infra-power', industry: 'INFRASTRUCTURE', severity: 'HIGH', title: 'Repeated power cuts and sparking transformer',
    posts: ['Power cut again at {place}, the transformer is sparking', 'Transformer near {place} is damaged, electricity goes off every night', 'Third power cut today at {place}, please restore electricity'] },
  { id: 'infra-streetlight', industry: 'INFRASTRUCTURE', severity: 'MODERATE', title: 'Streetlights not working',
    posts: ['Streetlights on the main road at {place} are not working', 'Street light near {place} broken, very dark at night, please fix', 'Streetlight outside {place} park still not working'] },
  { id: 'transport-bus', industry: 'TRANSPORT', severity: 'MODERATE', title: 'Bus route skipping stops',
    posts: ['Buses on the {place} route are skipping stops again', 'Waited an hour at {place}, the bus never came again, terrible', 'Route bus to {place} delayed again without notice'] },
  { id: 'transport-signal', industry: 'TRANSPORT', severity: 'HIGH', title: 'Signal light broken at busy junction',
    posts: ['Signal light at the {place} junction is broken, traffic chaos', 'Traffic stuck at {place} junction for two hours, signal light not working', 'Junction near {place} signal light still broken, please fix'] },
  { id: 'transport-metro', industry: 'TRANSPORT', severity: 'MODERATE', title: 'Metro station lift out of service',
    posts: ['Lift at {place} metro station not working, elderly people struggling', 'Metro station at {place} escalator broken again', 'Please fix the lift at {place} metro station'] },
  { id: 'env-flood', industry: 'ENVIRONMENT', severity: 'HIGH', title: 'Waterlogging after rain',
    posts: ['Streets at {place} flooded after the rain, water rising', 'Waterlogged roads at {place} again, water level knee deep, please help', 'Flooding again at {place}, rainfall drains are blocked'] },
  { id: 'env-garbage', industry: 'ENVIRONMENT', severity: 'MODERATE', title: 'Garbage not collected',
    posts: ['Garbage not collected at {place} again for five days', 'Waste piling up near {place}, burning smoke everywhere, please clear it', 'Garbage dump at {place} is overflowing, please clear it'] },
  { id: 'env-tree', industry: 'ENVIRONMENT', severity: 'HIGH', title: 'Fallen tree blocking the street',
    posts: ['A tree fell across the street at {place} and the lane is blocked', 'Fallen tree at {place} still blocking the lane, please help', 'Tree fell near {place} after the wind, please clear the fallen tree'] },
  { id: 'safety-dogs', industry: 'SAFETY', severity: 'HIGH', title: 'Stray dogs attacking people',
    posts: ['Stray dogs at {place} chased children again, unsafe to walk', 'Stray dogs near {place} are dangerous, a kid was injured', 'Unsafe at night near {place}, stray dogs everywhere, please help'] },
  { id: 'safety-fire', industry: 'SAFETY', severity: 'CRITICAL', title: 'Fire risk from exposed wiring',
    posts: ['Fire broke out near {place} from exposed wires, dangerous', 'Exposed wiring at {place} caused a small fire, danger', 'Fire risk at {place}, dangerous wires hanging low, please fix'] },
  { id: 'health-dengue', industry: 'HEALTH', severity: 'HIGH', title: 'Dengue cases and mosquito breeding',
    posts: ['Dengue fever cases rising at {place}, mosquitoes everywhere', 'Mosquito breeding at {place}, many fever cases, please help', 'Three families at {place} down with dengue, need fogging urgently'] },
  { id: 'health-toilet', industry: 'HEALTH', severity: 'MODERATE', title: 'Public toilet unusable',
    posts: ['Public toilet at {place} is locked and filthy, sanitation is terrible', 'Toilets near {place} still not working, please fix', 'Sanitation at {place} public toilet is terrible, please clean it'] },
  { id: 'edu-school', industry: 'EDUCATION', severity: 'MODERATE', title: 'School classroom roof leaking',
    posts: ['School classroom roof at {place} is still leaking, students sitting in water', 'Teachers at {place} school say the classroom is unsafe in rain', 'Students at {place} school need the classroom roof fixed, please help'] },
  { id: 'commerce-overcharge', industry: 'COMMERCE', severity: 'LOW', title: 'Shops overcharging',
    posts: ['Shops at {place} market overcharging again, prices above MRP', 'Vendors at {place} are overcharging again', 'Overcharging scam at {place} store, refund ignored, please help'] },
  { id: 'tourism-beach', industry: 'TOURISM', severity: 'MODERATE', title: 'Tourist area littered and unsafe',
    posts: ['Beach at {place} littered and dirty, tourists complaining again', 'Tourist spot at {place} has no lights at night, unsafe for tourists', 'Heritage museum at {place} closed again with no notice, please help tourists'] },
  { id: 'gov-certificate', industry: 'GOVERNANCE', severity: 'LOW', title: 'Certificates delayed at ward office',
    posts: ['Ward office at {place} delayed certificates for weeks', 'Corporation office at {place} ignored my complaint again', 'Ration office at {place} closed again during working hours, please help'] },
];

export const CHATTER = [
  'Good morning {place}! Lovely weather today', 'Best filter coffee in {place} is at the corner shop',
  'Cricket match in the evening at {place} ground', 'Anyone up for a walk at {place} tomorrow?',
  'Beautiful sunset from {place} today', 'Weekend plans: movie and biryani',
  'Traffic was fine today, reached office early', 'Happy to see the new park at {place}',
  'Temple festival at {place} this week', 'Book club meets at {place} library on Sunday',
  'Great service at the {place} hospital today, thank you doctors', 'Metro ride was smooth this morning',
];

export const ORG_NAMES = {
  INFRASTRUCTURE: ['City Roads Division', 'Metro Water & Drains', 'Power Distribution Circle'],
  TRANSPORT: ['City Bus Corporation', 'Metro Rail Operations'],
  ENVIRONMENT: ['Storm Water Cell', 'Solid Waste Department'],
  SAFETY: ['Fire & Rescue Services'],
  HEALTH: ['Public Health Department'],
  EDUCATION: ['Schools Directorate'],
  COMMERCE: [],            // deliberately unserved → the gap algorithm should flag it
  TOURISM: ['Tourism Development Board'],
  GOVERNANCE: ['Ward Services Office'],
};

export const RESPONSES = {
  ack: '{org} has received {voices} reports about "{title}" at {place}. A field team is assigned and will update this case within 24 hours.',
  action: 'Work completed at {place}: {fix}. Please tell us if the problem is actually fixed.',
  fixes: {
    INFRASTRUCTURE: 'the damaged section was repaired and inspected', TRANSPORT: 'the service was restored and staff briefed',
    ENVIRONMENT: 'the area was cleared and drains flushed', SAFETY: 'the hazard was removed and the area made safe',
    HEALTH: 'the site was sanitised and a health camp held', EDUCATION: 'the classroom was repaired',
    COMMERCE: 'inspectors visited the shops', TOURISM: 'the site was cleaned and lit', GOVERNANCE: 'pending applications were cleared',
  },
};

export const fill = (text, vars) => text.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
export const templateById = (id) => TEMPLATES.find((t) => t.id === id);

export const SCALES = {
  small: { users: 300, chatter: 2500, incidents: 80, maxVoices: 40, likes: 3000, label: 'Neighbourhood' },
  city: { users: 3000, chatter: 25000, incidents: 500, maxVoices: 180, likes: 30000, label: 'City' },
  metro: { users: 12000, chatter: 120000, incidents: 2000, maxVoices: 500, likes: 150000, label: 'Metro' },
  region: { users: 40000, chatter: 400000, incidents: 6000, maxVoices: 900, likes: 500000, label: 'Region', note: 'several minutes on a 2-core machine' },
};
