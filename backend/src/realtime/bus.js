// Domain events. Two fan-outs:
//   1. live sockets (console + app) — best effort, in-process
//   2. agent webhooks — durable, written to the webhook_deliveries outbox inside
//      the caller's transaction so "row committed but event lost" cannot happen.
import { EventEmitter } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Simulation context. Inside `simulation.run({ silent: true }, fn)` nothing is queued for
 * connected AI (simulated data never reaches external systems) and live events are tagged.
 */
export const simulation = new AsyncLocalStorage();

export const bus = new EventEmitter();
bus.setMaxListeners(100);

export const WEBHOOK_EVENTS = [
  'post.created', 'signal.created', 'case.created', 'case.updated', 'case.routed',
  'feedback.received', 'recommendation.decided', 'entity.verified',
  // accounts and accountability
  'post.mentioned', 'survey.response', 'report.submitted', 'report.reviewed', 'brief.created',
];
// events that belong to one account; that account's Industry AI receives them
const ACCOUNT_EVENTS = ['post.mentioned', 'survey.response', 'report.reviewed', 'brief.created'];

/** Strip anything an external AI must not see (reporter identities, devices, private data). */
function scrubForAgents(event, data) {
  const { reporter_id, reporter_device_id, author_device_id, email, password_hash, ...rest } = data ?? {};
  return rest;
}

// Which events each level can receive (its subscription picks from these).
//   SUPREME   everything
//   INDUSTRY  anything tagged with its industry: case.*, signal.created, post.created (by topic),
//             feedback.received, recommendation.decided, entity.verified
//   AGENT     its own cases' events + new signals in its industry
/**
 * @param db transaction client (required for durability)
 * @param event one of WEBHOOK_EVENTS
 * @param data payload; include `entity_id` and `category` (or `topic` / `industry`) for targeting
 * @param live optional { audience: 'admin'|'public'|userId|entityId-scoped } for sockets
 */
export async function publish(db, event, data, { live = { audience: 'admin' } } = {}) {
  const payload = scrubForAgents(event, data);
  const sim = simulation.getStore();
  if (sim?.silent) {
    if (sim.live) setImmediate(() => bus.emit('event', { event, data: { ...payload, simulated: true }, live, at: new Date().toISOString() }));
    return;
  }
  await db.q(`
    INSERT INTO webhook_deliveries (app_id, event, payload)
    SELECT a.id, $1, $2 FROM agent_apps a
    LEFT JOIN entities e ON e.id = a.entity_id
    WHERE a.status = 'ACTIVE' AND a.webhook_url IS NOT NULL AND $1 = ANY(a.webhook_events)
      AND (
        a.kind = 'SUPREME'
        OR (a.kind = 'INDUSTRY' AND a.industry = $4)
        OR (a.kind = 'AGENT' AND $1 LIKE 'case.%' AND a.entity_id::text = $3)
        OR (a.kind = 'AGENT' AND $1 = 'signal.created' AND e.status = 'VERIFIED' AND e.industry = $4)
        OR (a.kind = 'AGENT' AND $1 IN ('feedback.received','recommendation.decided') AND a.entity_id::text = $3)
        OR (a.kind = 'AGENT' AND $1 = ANY($5) AND a.entity_id::text = $3)
      )`, [event, payload, data?.entity_id ?? '', data?.category ?? data?.topic ?? data?.industry ?? '', ACCOUNT_EVENTS]);
  // sockets fire after commit is the caller's concern; emitting now is acceptable for UI hints
  setImmediate(() => bus.emit('event', { event, data: payload, live, at: new Date().toISOString() }));
}
