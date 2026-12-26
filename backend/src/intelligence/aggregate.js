// Signal → Case aggregation. Related reports join one case instead of spawning duplicates.
import { config } from '../config.js';
import { haversineKm } from './peaks.js';
import { maxSeverity } from './lens.js';

export const confidenceFor = (independent) => (independent >= 5 ? 'HIGH' : independent >= 2 ? 'MEDIUM' : 'LOW');

const samePlace = (a, b) => a && b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Picks the open case a new signal belongs to, or null. Pure — unit tested. */
export function pickCase(signal, candidates, { radiusKm = config.clusterRadiusKm } = {}) {
  let best = null;
  for (const c of candidates) {
    if (c.category !== signal.category) continue;
    let score = 0;
    if (signal.lat != null && c.lat != null) {
      const d = haversineKm(signal, c);
      if (d > radiusKm) continue;
      score = 2 - d / radiusKm;
    } else if (samePlace(signal.place, c.place)) {
      score = 1;
    } else {
      continue;
    }
    if (!best || score > best.score) best = { case: c, score };
  }
  return best?.case ?? null;
}

/**
 * Attaches the signal (already inserted) to a case inside the given transaction.
 * Returns { caseRow, created }.
 */
export async function attachSignal(db, signal) {
  const candidates = await db.many(`
    SELECT id, category, place, lat, lng, severity, status FROM cases
    WHERE category = $1 AND status NOT IN ('CLOSED','RESOLVED')
      AND updated_at >= now() - make_interval(hours => $2)
    ORDER BY updated_at DESC LIMIT 50`, [signal.category, config.clusterWindowHours]);
  let target = pickCase(signal, candidates);
  let created = false;
  if (!target) {
    target = await db.one(`
      INSERT INTO cases (title, category, severity, place, lat, lng, is_demo)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [signal.title, signal.category, signal.severity, signal.place ?? '', signal.lat, signal.lng, signal.is_demo ?? false]);
    created = true;
    await db.q(`INSERT INTO case_events (case_id, kind, actor_type, actor_label, message, data)
      VALUES ($1,'CREATED','SYSTEM','NEXA Lens','Case opened from a community signal', $2)`,
      [target.id, { signalId: signal.id }]);
  }
  await db.q('UPDATE signals SET case_id = $1 WHERE id = $2', [target.id, signal.id]);
  const { n } = await db.one(`
    SELECT count(DISTINCT COALESCE(reporter_id::text, reporter_device_id))::int AS n FROM signals WHERE case_id = $1`, [target.id]);
  const caseRow = await db.one(`
    UPDATE cases SET independent_reports = $2, confidence = $3, severity = $4,
      updated_at = now(), version = version + 1
    WHERE id = $1 RETURNING *`, [target.id, n, confidenceFor(n), maxSeverity(target.severity, signal.severity)]);
  if (!created) {
    await db.q(`INSERT INTO case_events (case_id, kind, actor_type, actor_label, message, data)
      VALUES ($1,'REPORT_ADDED','SYSTEM','NEXA Lens',$2,$3)`,
      [target.id, `Related report added — ${n} independent voice${n === 1 ? '' : 's'}`, { signalId: signal.id }]);
  }
  return { caseRow, created };
}
