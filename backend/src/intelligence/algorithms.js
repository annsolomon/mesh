// Pure, explainable algorithms behind the Industry and Supreme levels.
// Ported from the enterprise agent system (temporal_intelligence.py, market_gap.py,
// systemic_detector.py, cross_domain_analysis.py, matching.py) and kept free of SQL
// so every rule is unit-testable. Arithmetic, not a model: every number can be traced.

/**
 * Trend of a count series (oldest → newest): ratio of the newest bucket to the mean of the rest.
 * `minVolume` fixes the weakness the enterprise system documented: at tiny volume the
 * "nothing → something" rule labelled everything "emerging".
 */
export function classifyTrend(buckets, { minVolume = 3 } = {}) {
  if (!Array.isArray(buckets) || buckets.length < 2) return 'insufficient_data';
  const latest = buckets.at(-1);
  const prior = buckets.slice(0, -1);
  const priorAvg = prior.reduce((a, b) => a + b, 0) / prior.length;
  const total = latest + prior.reduce((a, b) => a + b, 0);
  if (total === 0) return 'no_activity';
  if (total < minVolume) return 'low_volume';
  if (priorAvg === 0) return 'emerging';
  const ratio = latest / priorAvg;
  if (ratio >= 2) return 'emerging';
  if (ratio >= 1.3) return 'growing';
  if (ratio <= 0.5) return 'declining';
  return 'stable';
}

/**
 * Demand (open cases) vs supply (spare organisation capacity, in cases).
 * `affected` is the demand figure; callers pass open cases.
 * 0 = covered · 0.4+ undersupplied · 0.75+ high opportunity · 1 = demand with no organisation at all.
 */
export function gapScore({ affected, organisations, remainingCapacity }) {
  if (!affected) return { score: 0, label: 'no demand' };
  if (!organisations) return { score: 1, label: 'high opportunity' };
  const score = Math.round((1 - Math.min(remainingCapacity / affected, 1)) * 100) / 100;
  return { score, label: score >= 0.75 ? 'high opportunity' : score >= 0.4 ? 'undersupplied' : 'well covered' };
}

// ── TF-IDF + cosine (the systemic detector's "same problem?" test) ──────────
const STOP = new Set(('a an and are as at be by for from has have in is it its of on or that the this to was were will with '
  + 'near our we i my me you your they their there here not no very too so just been being into over under after before '
  + 'again still also more most some any all can cant cannot dont do does did').split(' '));

export function tokens(text) {
  return String(text ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter((t) => t.length > 2 && !STOP.has(t))
    .map((t) => (t.length > 4 && t.endsWith('s') ? t.slice(0, -1) : t));   // potholes → pothole
}

/** Returns an n×n cosine similarity matrix for the given documents (smoothed idf, l2-normalised). */
export function similarityMatrix(docs) {
  const toks = docs.map(tokens);
  const df = new Map();
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) ?? 0) + 1);
  const n = docs.length;
  const vecs = toks.map((t) => {
    const tf = new Map();
    for (const w of t) tf.set(w, (tf.get(w) ?? 0) + 1);
    const v = new Map();
    for (const [w, c] of tf) v.set(w, c * (Math.log((1 + n) / (1 + df.get(w))) + 1));
    const norm = Math.sqrt([...v.values()].reduce((a, x) => a + x * x, 0)) || 1;
    for (const [w, x] of v) v.set(w, x / norm);
    return v;
  });
  return vecs.map((a) => vecs.map((b) => {
    let s = 0;
    const [small, big] = a.size < b.size ? [a, b] : [b, a];
    for (const [w, x] of small) s += x * (big.get(w) ?? 0);
    return Math.round(s * 1000) / 1000;
  }));
}

/** Pairs of items whose text is at least `threshold` similar, most similar first. */
export function similarPairs(items, { text = (x) => x.text, threshold = 0.3, limit = 20 } = {}) {
  if (items.length < 2) return [];
  const m = similarityMatrix(items.map(text));
  const pairs = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (m[i][j] >= threshold) pairs.push({ a: items[i], b: items[j], similarity: m[i][j] });
    }
  }
  return pairs.sort((x, y) => y.similarity - x.similarity).slice(0, limit);
}

/**
 * Capacity-aware organisation match for an unrouted case.
 * Place overlap with the service area matters most, then spare capacity, then track record.
 */
export function rankOrganisations(caseRow, orgs, { capacity = 10 } = {}) {
  const placeTokens = new Set(tokens(caseRow.place));
  return orgs.map((o) => {
    const area = tokens(`${o.service_area ?? ''} ${o.name ?? ''}`);
    const overlap = area.filter((t) => placeTokens.has(t)).length;
    const open = Number(o.open_cases ?? 0);
    const spare = Math.max(capacity - open, 0);
    const responseRate = Number(o.response_rate ?? 0);
    const score = Math.round(((overlap ? 2 + overlap : 0) + (spare / capacity) * 1.5 + responseRate) * 100) / 100;
    const why = [
      overlap ? `service area matches "${caseRow.place}"` : null,
      `${spare}/${capacity} capacity free`,
      o.cases_total ? `responded to ${Math.round(responseRate * 100)}% of its cases` : 'no track record yet',
    ].filter(Boolean);
    return { entityId: o.id, name: o.name, score, spareCapacity: spare, why };
  }).filter((r) => r.spareCapacity > 0 || orgs.length === 1)
    .sort((a, b) => b.score - a.score);
}
