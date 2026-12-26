import { bus } from '../realtime/bus.js';

export async function notify(db, userId, { kind, title, body = '', ref = null }) {
  if (!userId) return;
  await db.q('INSERT INTO notifications (user_id, kind, title, body, ref) VALUES ($1,$2,$3,$4,$5)', [userId, kind, title, body, ref]);
  setImmediate(() => bus.emit('event', { event: 'notification', data: { kind, title, ref }, live: { audience: `user:${userId}` }, at: new Date().toISOString() }));
}

/** Everyone who reported into a case, plus followers of the case's reporters are NOT included (privacy). */
export async function notifyCaseReporters(db, caseId, payload, { exceptUserId } = {}) {
  const rows = await db.many('SELECT DISTINCT reporter_id FROM signals WHERE case_id = $1 AND reporter_id IS NOT NULL', [caseId]);
  for (const r of rows) if (r.reporter_id !== exceptUserId) await notify(db, r.reporter_id, payload);
}
