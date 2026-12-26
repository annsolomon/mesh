import { q } from '../db/pool.js';

/** Append-only audit trail for privileged actions. `db` may be a transaction client. */
export async function audit(db, { actorType, actorId, action, target, meta = {}, requestId }) {
  await (db?.q ?? q)(
    'INSERT INTO audit_log (actor_type, actor_id, action, target, meta, request_id) VALUES ($1,$2,$3,$4,$5,$6)',
    [actorType, actorId ?? null, action, target ?? null, meta, requestId ?? null],
  );
}
