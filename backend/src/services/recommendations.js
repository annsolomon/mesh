import { forbidden, notFound, unprocessable } from '../lib/errors.js';
import { addEvent, postEntityUpdate, routeCase, transition } from './cases.js';
import { publish } from '../realtime/bus.js';
import { audit } from '../lib/audit.js';

import { AGENT_KINDS, INDUSTRY_KINDS, SUPREME_KINDS } from './levels.js';

// What each level may propose lives in levels.js. An organisation may decide the kinds its own agent can propose.
export { AGENT_KINDS, INDUSTRY_KINDS, SUPREME_KINDS };
const ENTITY_DECIDABLE = new Set(AGENT_KINDS);

export const riskFor = (kind) => ({ NOTE: 'LOW', ACTION: 'MEDIUM', STATUS_CHANGE: 'MEDIUM', RESPONSE: 'HIGH', ROUTE: 'HIGH', REOPEN: 'HIGH', REPLY: 'HIGH', SURVEY: 'MEDIUM' }[kind] ?? 'MEDIUM');

// Kinds an account may let its own Industry AI publish without a person (ai_autopublish). Always labelled and audited.
export const AUTOPUBLISH_KINDS = new Set(['REPLY', 'RESPONSE']);

/**
 * Stores a recommendation, and executes it straight away when the account has chosen autopublish for
 * this kind. `target` = { caseId?, entityId?, postId? }.
 */
export async function propose(db, { target, appId = null, source, kind, summary, reason = '', payload = {}, evidence = [], confidence = 'MEDIUM' }) {
  const rec = await db.one(`INSERT INTO recommendations (case_id, entity_id, post_id, app_id, source, kind, summary, reason, payload, evidence, confidence, risk)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
  [target.caseId ?? null, target.entityId ?? null, target.postId ?? null, appId, source, kind, summary, reason, payload, JSON.stringify(evidence), confidence, riskFor(kind)]);
  if (source !== 'AGENT' || !AUTOPUBLISH_KINDS.has(kind)) return rec;
  const owner = await db.one(`SELECT e.id, e.name, e.ai_autopublish, e.owner_id FROM entities e
    WHERE e.id = COALESCE($1, (SELECT entity_id FROM cases WHERE id = $2))`, [target.entityId ?? null, target.caseId ?? null]);
  if (!owner?.ai_autopublish) return rec;
  return decide(db, rec.id, { userId: owner.owner_id, role: 'VERIFIED', entityId: owner.id, entityName: owner.name, requestId: `autopublish:${rec.id}`, auto: true },
    { decision: 'APPROVE', note: 'Published automatically by the account\'s Industry AI (autopublish on)' });
}

/**
 * AI recommends → a human decides → the system executes.
 * decider = { userId, role, entityId, entityName, label, requestId }
 */
export async function decide(db, recId, decider, { decision, note = '', editedText }) {
  const rec = await db.one(`SELECT r.*, COALESCE(c.entity_id, r.entity_id) AS target_entity, r.entity_id AS rec_entity, c.category
    FROM recommendations r LEFT JOIN cases c ON c.id = r.case_id WHERE r.id = $1 FOR UPDATE OF r`, [recId]);
  if (!rec) throw notFound('Recommendation not found');
  if (rec.status !== 'PENDING') throw unprocessable(`Already ${rec.status.toLowerCase()}`);
  const isAdmin = decider.role === 'ADMIN';
  if (!isAdmin) {
    if (decider.entityId !== rec.target_entity || !ENTITY_DECIDABLE.has(rec.kind)) throw forbidden('Only an admin can decide this recommendation');
  }

  if (decision === 'APPROVE') {
    const actor = {
      type: isAdmin ? 'ADMIN' : 'ENTITY', role: decider.role, userId: decider.userId, entityId: decider.entityId,
      label: isAdmin ? 'NEXA Admin' : decider.entityName, requestId: decider.requestId, viaRecommendation: rec.id,
    };
    const text = (editedText ?? rec.payload.text ?? rec.summary).toString().slice(0, 2000);
    switch (rec.kind) {
      case 'RESPONSE': await postEntityUpdate(db, rec.case_id, 'RESPONSE', text, { ...actor, label: isAdmin ? 'NEXA Admin' : decider.entityName }); break;
      case 'ACTION': await postEntityUpdate(db, rec.case_id, 'ACTION', text, actor); break;
      case 'NOTE': await addEvent(db, rec.case_id, { kind: 'NOTE', actorType: actor.type, actorId: decider.userId, actorLabel: actor.label, message: text, isPublic: false }); break;
      case 'STATUS_CHANGE': await transition(db, rec.case_id, rec.payload.to, actor, { message: text }); break;
      case 'ROUTE': await routeCase(db, rec.case_id, rec.payload.entityId, actor, { note: 'approved Supreme recommendation' }); break;
      case 'REOPEN': await transition(db, rec.case_id, 'REOPENED', actor, { message: text }); break;
      case 'REPLY': {
        const { replyAsAccount } = await import('./accountability.js');
        const operator = isAdmin ? (await db.one('SELECT owner_id FROM entities WHERE id = $1', [rec.target_entity])).owner_id : decider.userId;
        await replyAsAccount(db, { entityId: rec.target_entity, postId: rec.post_id ?? rec.payload.postId, text, userId: operator,
          aiDrafted: rec.source === 'AGENT' && (editedText == null || editedText === rec.payload.text), requestId: decider.requestId });
        break;
      }
      case 'SURVEY': {
        const { createSurvey } = await import('./accountability.js');
        await createSurvey(db, rec.target_entity, rec.payload.survey ?? rec.payload, { source: rec.source === 'AGENT' ? 'AGENT' : 'ENTITY', userId: decider.userId });
        break;
      }
      default: throw unprocessable(`Unknown recommendation kind ${rec.kind}`);
    }
  }
  const updated = await db.one(`UPDATE recommendations SET status = $2, decided_by = $3, decision_note = $4, decided_at = now()
    WHERE id = $1 RETURNING *`, [recId, decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', decider.userId, note]);
  await audit(db, { actorType: isAdmin ? 'ADMIN' : 'ENTITY', actorId: decider.userId, action: `RECOMMENDATION_${updated.status}${decider.auto ? '_AUTO' : ''}`, target: recId, meta: { kind: rec.kind, caseId: rec.case_id, postId: rec.post_id }, requestId: decider.requestId });
  await publish(db, 'recommendation.decided', { id: recId, case_id: rec.case_id, entity_id: rec.target_entity, category: rec.category, source: rec.source, kind: rec.kind, status: updated.status, automatic: Boolean(decider.auto) }, { live: { audience: 'admin' } });
  return updated;
}

export const shapeRec = (r) => ({
  id: r.id, caseId: r.case_id, caseNo: r.case_no, caseTitle: r.case_title, entityId: r.entity_id ?? null, postId: r.post_id ?? null,
  postExcerpt: r.post_excerpt ?? null, source: r.source, app: r.app_name ?? null,
  kind: r.kind, summary: r.summary, reason: r.reason, payload: r.payload, evidence: r.evidence,
  confidence: r.confidence, risk: r.risk, status: r.status, decisionNote: r.decision_note,
  decidedAt: r.decided_at, createdAt: r.created_at,
});
