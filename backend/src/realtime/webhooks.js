// Outbox dispatcher: delivers webhook_deliveries with HMAC signatures, exponential backoff + jitter.
import { many, q } from '../db/pool.js';
import { config } from '../config.js';
import { hmacHex } from '../lib/crypto.js';
import { log } from '../lib/log.js';
import { assertSafeTarget } from '../lib/egress.js';

export const backoffMs = (attempt) => {
  const base = Math.min(2 ** attempt * 1000, 15 * 60 * 1000);
  return base / 2 + Math.floor(Math.random() * (base / 2));
};

export async function dispatchOnce({ fetchImpl = fetch, limit = 20 } = {}) {
  const rows = await many(`
    UPDATE webhook_deliveries d SET attempts = attempts + 1, next_attempt_at = now() + interval '5 minutes'
    WHERE d.id IN (
      SELECT id FROM webhook_deliveries WHERE status = 'PENDING' AND next_attempt_at <= now()
      ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
    RETURNING d.*, (SELECT row_to_json(a) FROM (SELECT webhook_url, webhook_secret, status FROM agent_apps WHERE id = d.app_id) a) AS app`, [limit]);
  for (const d of rows) {
    const body = JSON.stringify({ id: d.event_id, event: d.event, createdAt: d.created_at, data: d.payload });
    try {
      if (!d.app || d.app.status !== 'ACTIVE') throw new Error('app inactive');
      await assertSafeTarget(d.app.webhook_url);
      const res = await fetchImpl(d.app.webhook_url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-nexa-event': d.event,
          'x-nexa-delivery': String(d.id),
          'x-nexa-signature-256': `sha256=${hmacHex(d.app.webhook_secret, body)}`,
        },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await q(`UPDATE webhook_deliveries SET status='DELIVERED', last_error=NULL WHERE id=$1`, [d.id]);
    } catch (e) {
      const dead = d.attempts >= config.webhookMaxAttempts;
      await q(`UPDATE webhook_deliveries SET status=$2, last_error=$3, next_attempt_at = now() + ($4 || ' milliseconds')::interval WHERE id=$1`,
        [d.id, dead ? 'DEAD' : 'PENDING', String(e.message).slice(0, 300), String(backoffMs(d.attempts))]);
      if (dead) log.warn('webhook_dead', { deliveryId: d.id, event: d.event });
    }
  }
  return rows.length;
}

export function startWebhookWorker() {
  let stopped = false;
  const loop = async () => {
    while (!stopped) {
      try { await dispatchOnce(); } catch (e) { log.error('webhook_worker', { message: e.message }); }
      await new Promise((r) => setTimeout(r, 2000));
    }
  };
  loop();
  return () => { stopped = true; };
}
