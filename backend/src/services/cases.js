import { config } from '../config.js';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.js';
import { transitionDenied, OUTCOME_STATUSES } from '../cases/stateMachine.js';
import { publish } from '../realtime/bus.js';
import { notifyCaseReporters } from './notify.js';
import { audit } from '../lib/audit.js';

export async function addEvent(db, caseId, { kind, actorType, actorId = null, actorLabel = '', message = '', data = {}, isPublic = true }) {
  return db.one(`INSERT INTO case_events (case_id, kind, actor_type, actor_id, actor_label, message, data, public)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [caseId, kind, actorType, actorId, actorLabel, message, data, isPublic]);
}

async function lockCase(db, caseId) {
  const c = await db.one('SELECT * FROM cases WHERE id = $1 FOR UPDATE', [caseId]);
  if (!c) throw notFound('Case not found');
  return c;
}

/**
 * actor = { type: 'ADMIN'|'ENTITY'|'SYSTEM', role, userId, label, entityId, requestId }
 * expectedVersion (optional) → optimistic concurrency, 409 on mismatch.
 */
export async function transition(db, caseId, to, actor, { message = '', expectedVersion } = {}) {
  const c = await lockCase(db, caseId);
  if (expectedVersion != null && expectedVersion !== c.version) {
    throw conflict('This case changed since you loaded it', { serverVersion: c.version, clientVersion: expectedVersion, serverStatus: c.status });
  }
  const denied = actor.type === 'SYSTEM' ? null : transitionDenied({
    from: c.status, to, actorRole: actor.role, isRoutedEntity: Boolean(actor.entityId && actor.entityId === c.entity_id),
  });
  if (denied) throw actor.role === 'ADMIN' || denied.startsWith('A case') ? unprocessable(denied) : forbidden(denied);

  const updated = await db.one(`
    UPDATE cases SET status = $2, version = version + 1, updated_at = now(),
      first_response_at = CASE WHEN $2 = 'ACKNOWLEDGED' THEN COALESCE(first_response_at, now()) ELSE first_response_at END,
      resolved_at = CASE WHEN $2 IN ('RESOLVED','CLOSED') THEN COALESCE(resolved_at, now())
                         WHEN $2 = 'REOPENED' THEN NULL ELSE resolved_at END
    WHERE id = $1 RETURNING *`, [caseId, to]);
  const kind = OUTCOME_STATUSES.has(to) ? 'OUTCOME' : 'STATUS';
  await addEvent(db, caseId, {
    kind, actorType: actor.type, actorId: actor.userId ?? actor.appId ?? null, actorLabel: actor.label,
    message: message || `Status changed to ${to.replace(/_/g, ' ').toLowerCase()}`, data: { from: c.status, to },
  });
  await audit(db, { actorType: actor.type, actorId: actor.userId, action: 'CASE_STATUS', target: caseId, meta: { from: c.status, to }, requestId: actor.requestId });
  await publish(db, 'case.updated', caseWebhookView(updated), { live: { audience: 'admin' } });
  if (OUTCOME_STATUSES.has(to) || to === 'ACKNOWLEDGED' || to === 'REOPENED') {
    await notifyCaseReporters(db, caseId, {
      kind: 'CASE_UPDATE', title: `Update on "${c.title}"`,
      body: OUTCOME_STATUSES.has(to) ? 'An outcome was reported. Tell us if the issue actually improved.' : `Now ${to.replace(/_/g, ' ').toLowerCase()}`,
      ref: `case:${caseId}`,
    });
  }
  return updated;
}

export async function routeCase(db, caseId, entityId, actor, { note = '' } = {}) {
  const c = await lockCase(db, caseId);
  const entity = await db.one(`SELECT id, name, industry, status FROM entities WHERE id = $1`, [entityId]);
  if (!entity || entity.status !== 'VERIFIED') throw unprocessable('Cases can only be routed to verified organisations');
  if (!['DETECTED', 'VERIFYING', 'REOPENED', 'ROUTED'].includes(c.status)) throw unprocessable(`A ${c.status.toLowerCase()} case can't be routed`);
  const updated = await db.one(`UPDATE cases SET entity_id = $2, status = 'ROUTED', version = version + 1, updated_at = now()
    WHERE id = $1 RETURNING *`, [caseId, entityId]);
  await addEvent(db, caseId, {
    kind: 'ROUTED', actorType: actor.type, actorId: actor.userId, actorLabel: actor.label,
    message: `Routed to ${entity.name}${note ? ` — ${note}` : ''}`, data: { entityId, industry: entity.industry },
  });
  await audit(db, { actorType: actor.type, actorId: actor.userId, action: 'CASE_ROUTED', target: caseId, meta: { entityId }, requestId: actor.requestId });
  await publish(db, 'case.routed', caseWebhookView(updated), { live: { audience: `entity:${entityId}` } });
  await publish(db, 'case.updated', caseWebhookView(updated), { live: { audience: 'admin' } });
  return updated;
}

/** Official response / action from the routed organisation (or admin). */
export async function postEntityUpdate(db, caseId, kind, text, actor) {
  const c = await lockCase(db, caseId);
  if (actor.role !== 'ADMIN' && actor.entityId !== c.entity_id) throw forbidden('Only the routed organisation can respond');
  const ev = await addEvent(db, caseId, {
    kind, actorType: actor.type, actorId: actor.userId, actorLabel: actor.label, message: text,
    data: actor.viaRecommendation ? { recommendationId: actor.viaRecommendation } : {},
  });
  await db.q(`UPDATE cases SET updated_at = now(), version = version + 1,
      first_response_at = CASE WHEN $2 = 'RESPONSE' THEN COALESCE(first_response_at, now()) ELSE first_response_at END
    WHERE id = $1`, [caseId, kind]);
  if (kind === 'RESPONSE' && c.status === 'ROUTED') {
    await transition(db, caseId, 'ACKNOWLEDGED', { ...actor, role: 'ADMIN' }, { message: 'Acknowledged with an official response' });
  }
  await notifyCaseReporters(db, caseId, {
    kind: 'OFFICIAL_RESPONSE', title: `${actor.label} responded`, body: text.slice(0, 140), ref: `case:${caseId}`,
  });
  await publish(db, 'case.updated', { ...caseWebhookView(c), lastEvent: { kind, message: text } }, { live: { audience: 'public' } });
  return ev;
}

/** Community feedback closes the loop. Too many "no" votes on an outcome → reopen (policy). */
export async function recordFeedback(db, caseId, userId, verdict, comment) {
  const c = await lockCase(db, caseId);
  if (!OUTCOME_STATUSES.has(c.status) && c.status !== 'MONITORING' && c.status !== 'ACTION_TAKEN') {
    throw unprocessable('Feedback opens once an outcome or action has been reported');
  }
  await db.q(`INSERT INTO feedback (case_id, user_id, verdict, comment) VALUES ($1,$2,$3,$4)
    ON CONFLICT (case_id, user_id) DO UPDATE SET verdict = EXCLUDED.verdict, comment = EXCLUDED.comment, created_at = now()`,
    [caseId, userId, verdict, comment ?? '']);
  const tally = await db.one(`SELECT count(*) FILTER (WHERE verdict='YES')::int AS yes, count(*) FILTER (WHERE verdict='PARTIAL')::int AS partial,
    count(*) FILTER (WHERE verdict='NO')::int AS no, count(*)::int AS total FROM feedback WHERE case_id = $1`, [caseId]);
  await addEvent(db, caseId, {
    kind: 'FEEDBACK', actorType: 'USER', actorLabel: 'Community',
    message: `Community says: ${tally.yes} improved · ${tally.partial} partly · ${tally.no} not improved`, data: tally,
  });
  await publish(db, 'feedback.received', { case_id: caseId, entity_id: c.entity_id, category: c.category, tally }, { live: { audience: 'admin' } });

  let reopen = null;
  const wantsReopen = ['RESOLVED', 'PARTIALLY_RESOLVED'].includes(c.status)
    && tally.no >= config.reopenNoThreshold && tally.no > tally.yes;
  if (wantsReopen) {
    if (config.reopenPolicy === 'auto') {
      await transition(db, caseId, 'REOPENED', { type: 'SYSTEM', label: 'Community feedback policy' }, { message: 'Reopened: most people say the issue is not fixed' });
      reopen = 'REOPENED';
    } else {
      const pending = await db.one(`SELECT id FROM recommendations WHERE case_id = $1 AND kind = 'REOPEN' AND status = 'PENDING'`, [caseId]);
      if (!pending) {
        await db.q(`INSERT INTO recommendations (case_id, source, kind, summary, reason, evidence, confidence, risk)
          VALUES ($1,'SYSTEM','REOPEN',$2,$3,$4,'MEDIUM','MEDIUM')`,
          [caseId, `Reopen "${c.title}"`, `${tally.no} of ${tally.total} people say the issue did not improve`, JSON.stringify([{ type: 'feedback', ...tally }])]);
        await addEvent(db, caseId, { kind: 'REOPEN_SUGGESTED', actorType: 'SYSTEM', actorLabel: 'NEXA', message: 'Community feedback suggests this is not fixed — reopen awaiting review' });
      }
      reopen = 'SUGGESTED';
    }
  }
  return { tally, reopen };
}

export function caseWebhookView(c) {
  return {
    id: c.id, case_no: c.case_no, title: c.title, category: c.category, severity: c.severity,
    confidence: c.confidence, status: c.status, place: c.place, lat: c.lat, lng: c.lng,
    independent_reports: c.independent_reports, entity_id: c.entity_id, version: c.version,
    created_at: c.created_at, updated_at: c.updated_at,
  };
}

export const CASE_FIELDS = `c.id, c.case_no, c.title, c.category, c.severity, c.confidence, c.status, c.place, c.lat, c.lng,
  c.independent_reports, c.entity_id, c.version, c.is_demo, c.first_response_at, c.resolved_at, c.created_at, c.updated_at,
  e.name AS entity_name, e.industry AS entity_industry`;

export const shapeCase = (c) => ({
  id: c.id, caseNo: c.case_no, title: c.title, category: c.category, severity: c.severity, confidence: c.confidence,
  status: c.status, place: c.place, lat: c.lat, lng: c.lng, independentReports: c.independent_reports,
  entity: c.entity_id ? { id: c.entity_id, name: c.entity_name, industry: c.entity_industry } : null,
  version: c.version, isDemo: c.is_demo, firstResponseAt: c.first_response_at, resolvedAt: c.resolved_at,
  createdAt: c.created_at, updatedAt: c.updated_at,
});
