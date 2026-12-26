// Pure peak-detection maths, kept separate from SQL so it is unit-testable.

/**
 * Flags buckets whose volume is anomalous relative to the trailing window.
 * z = (x - mean(prev w)) / max(stdev(prev w), floor). A peak needs z >= zMin
 * AND at least minCount voices, so a jump from 0 to 1 is never a "peak".
 */
export function detectPeaks(values, { window = 6, zMin = 2.5, minCount = 3, stdevFloor = 1 } = {}) {
  const out = [];
  for (let i = 0; i < values.length; i++) {
    const prev = values.slice(Math.max(0, i - window), i);
    if (prev.length < Math.min(3, window)) { out.push({ index: i, z: 0, peak: false }); continue; }
    const mean = prev.reduce((a, b) => a + b, 0) / prev.length;
    const variance = prev.reduce((a, b) => a + (b - mean) ** 2, 0) / prev.length;
    const sd = Math.max(Math.sqrt(variance), stdevFloor);
    const z = (values[i] - mean) / sd;
    out.push({ index: i, z: Math.round(z * 100) / 100, peak: z >= zMin && values[i] >= minCount, baseline: Math.round(mean * 100) / 100 });
  }
  return out;
}

/** Relative change between two windows, safe for zeros. */
export function momentum(current, previous) {
  if (previous === 0) return current === 0 ? 0 : 1;
  return Math.round(((current - previous) / previous) * 100) / 100;
}

export function haversineKm(a, b) {
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
