// Shared simulation machinery:
//   · bulk writers for simulated people, posts and likes (fast, tagged with the run)
//   · the built-in engines that play each AI level when a simulation runs
//     (the same algorithms the Graph API serves; recommendations still need a human decision)
import bcrypt from 'bcryptjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { many, one, q, tx } from '../db/pool.js';
import { analyze } from '../intelligence/lens.js';
import { industryIntelligence } from '../intelligence/industry.js';
import { answer } from '../intelligence/supreme.js';
import { addEvent } from '../services/cases.js';
import { riskFor } from '../services/recommendations.js';
import { DISTRICTS, ORG_NAMES, PLACES, RESPONSES, fill } from './catalog.js';

export const ENGINE_LABEL = {
  INDUSTRY: 'Built-in Industry engine',
  AGENT: 'Built-in Organisation engine',
  SUPREME: 'Built-in Supreme engine',
};

let simHash = null;
const hash = async () => (simHash ??= await bcrypt.hash(randomBytes(24).toString('hex'), 4));   // nobody knows this password

export async function newRun(kind, label, params, userId) {
  return one(`INSERT INTO sim_runs (kind, label, params, created_by) VALUES ($1,$2,$3,$4) RETURNING *`, [kind, label, params, userId ?? null]);
}
export const finishRun = (id, { stats, trace, error }) => q(`UPDATE sim_runs SET stats = COALESCE($2, stats), trace = COALESCE($3, trace),
  status = CASE WHEN $4::text IS NULL THEN 'DONE' ELSE 'FAILED' END, error = $4, finished_at = now() WHERE id = $1`,
[id, stats ?? null, trace ? JSON.stringify(trace) : null, error ?? null]);
export const progress = (id, stats) => q(`UPDATE sim_runs SET stats = $2 WHERE id = $1`, [id, stats]);

const FIRST = ['Arun', 'Priya', 'Karthik', 'Divya', 'Suresh', 'Lakshmi', 'Vijay', 'Meena', 'Rahul', 'Anitha', 'Ravi', 'Deepa', 'Sanjay', 'Kavya', 'Imran', 'Fathima', 'Joseph', 'Mary', 'Gopal', 'Nila'];
const LAST = ['K', 'S', 'R', 'M', 'N', 'P', 'V', 'T', 'A', 'J'];

/** Inserts `n` simulated citizens. Handles look like s1a2b_123 and can never log in. */
export async function createPeople(db, runId, n, rnd) {
  const tag = runId.replace(/-/g, '').slice(0, 5);
  const start = Number((await db.one(`SELECT count(*)::int AS c FROM users WHERE sim_run_id = $1`, [runId])).c);
  const handles = []; const names = []; const emails = []; const created = [];
  for (let i = start; i < start + n; i++) {
    const hnd = `s${tag}_${i}`;
    handles.push(hnd);
    names.push(`${rnd.pick(FIRST)} ${rnd.pick(LAST)}.`);
    emails.push(`${hnd}@sim.nexa.local`);
    created.push(new Date(Date.now() - rnd.int(40, 400) * 86400e3));
  }
  const rows = [];
  for (let i = 0; i < handles.length; i += 5000) {
    rows.push(...await db.many(`INSERT INTO users (handle, display_name, email, password_hash, is_demo, sim_run_id, created_at)
      SELECT h, d, e, $4, true, $5, c FROM unnest($1::text[], $2::text[], $3::text[], $6::timestamptz[]) AS t(h, d, e, c)
      RETURNING id, handle`, [handles.slice(i, i + 5000), names.slice(i, i + 5000), emails.slice(i, i + 5000), await hash(), runId, created.slice(i, i + 5000)]));
  }
  return rows;
}

const lensCache = new Map();
const lensOf = (text) => {
  if (!lensCache.has(text)) { if (lensCache.size > 20000) lensCache.clear(); lensCache.set(text, analyze(text)); }
  return lensCache.get(text);
};

/** posts: [{ id?, authorId, content, place, lat, lng, createdAt }] → inserted with the real Lens classification. */
export async function insertPosts(db, runId, posts) {
  const out = [];
  for (let i = 0; i < posts.length; i += 5000) {
    const chunk = posts.slice(i, i + 5000).map((p) => ({ ...p, id: p.id ?? randomUUID(), lens: lensOf(p.content) }));
    const col = (f) => chunk.map(f);
    await db.q(`INSERT INTO posts (id, author_id, content, place, lat, lng, topic, intent, severity, sentiment, signal_suggested,
        is_demo, sim_run_id, created_at, received_at, via_mesh, hop_count)
      SELECT id, a, c, pl, la, ln, tp, it, sv, se, ss, true, $12, ca, ca, vm, hc
      FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::float8[], $6::float8[], $7::text[], $8::text[], $9::text[],
                  $10::real[], $11::boolean[], $13::timestamptz[], $14::boolean[], $15::int[])
        AS t(id, a, c, pl, la, ln, tp, it, sv, se, ss, ca, vm, hc)`,
    [col((p) => p.id), col((p) => p.authorId), col((p) => p.content), col((p) => p.place ?? null), col((p) => p.lat ?? null), col((p) => p.lng ?? null),
      col((p) => p.lens.topic), col((p) => p.lens.intent), col((p) => p.lens.severity), col((p) => p.lens.sentiment), col((p) => p.lens.signalSuggested),
      runId, col((p) => p.createdAt ?? new Date()), col((p) => Boolean(p.viaMesh)), col((p) => (p.viaMesh ? p.hops ?? 1 : 0))]);
    out.push(...chunk);
  }
  return out;
}

export async function insertLikes(db, pairs) {
  let n = 0;
  for (let i = 0; i < pairs.length; i += 10000) {
    const c = pairs.slice(i, i + 10000);
    const r = await db.q(`INSERT INTO likes (user_id, post_id) SELECT * FROM unnest($1::uuid[], $2::uuid[]) ON CONFLICT DO NOTHING`,
      [c.map((p) => p[0]), c.map((p) => p[1])]);
    n += r.rowCount;
  }
  return n;
}

/** A verified simulated organisation with an operator account. */
export async function createOrganisation(db, runId, industry, name, district, operator) {
  const e = await db.one(`INSERT INTO entities (name, industry, status, owner_id, verified_at, service_area, description, is_demo, sim_run_id)
    VALUES ($1,$2,'VERIFIED',$3, now() - interval '200 days', $4, $5, true, $6) RETURNING *`,
  [name, industry, operator.id, DISTRICTS[district] ?? '', `Simulated ${industry.toLowerCase()} organisation`, runId]);
  await db.q(`UPDATE users SET role = 'VERIFIED', entity_id = $1 WHERE id = $2`, [e.id, operator.id]);
  return e;
}

export async function ensureOrganisation(runId, industry, rnd) {
  const existing = await one(`SELECT e.*, u.id AS op_id FROM entities e JOIN users u ON u.entity_id = e.id AND u.role = 'VERIFIED'
    WHERE e.industry = $1 AND e.status = 'VERIFIED' ORDER BY e.sim_run_id NULLS FIRST LIMIT 1`, [industry]);
  if (existing) return { entity: existing, created: false };
  return tx(async (db) => {
    const [op] = await createPeople(db, runId, 1, rnd);
    const district = rnd.pick(Object.keys(DISTRICTS));
    const name = `SIM ${ORG_NAMES[industry]?.[0] ?? `${industry.charAt(0)}${industry.slice(1).toLowerCase()} Services`}`;
    const e = await createOrganisation(db, runId, industry, name, district, op);
    return { entity: { ...e, op_id: op.id }, created: true };
  });
}

export const placeByName = (name) => PLACES.find((p) => p.name === name);

// ── built-in engines: one per level ────────────────────────────────────

/** Level 2: read the industry, note what the algorithms see about this case, propose a route. */
export async function industryEngine(caseRow) {
  const x = await industryIntelligence(caseRow.category, { window: '24h' });
  const a = x.algorithms;
  const routeEntry = a.routing.find((r) => r.case.id === caseRow.id);
  const recurring = a.recurring.find((r) => r.items.some((i) => i.id === caseRow.id));
  const similar = a.similarCases.filter((p) => p.a.id === caseRow.id || p.b.id === caseRow.id);
  const cross = a.crossIndustry.find((h) => h.place.toLowerCase() === (caseRow.place ?? '').toLowerCase());
  const findings = {
    engine: ENGINE_LABEL.INDUSTRY, trend: a.velocity.trend, gap: a.demandSupply.gapScore, gapLabel: a.demandSupply.label,
    organisations: a.demandSupply.organisations, recurring: recurring ? recurring.cases : 0, similar: similar.length,
    crossIndustry: cross ? cross.otherIndustries : null, candidates: routeEntry?.candidates ?? [],
  };
  const lines = [
    `${caseRow.category.toLowerCase()} is ${a.velocity.trend.replace('_', ' ')}; demand vs supply gap ${a.demandSupply.gapScore} (${a.demandSupply.label}).`,
    recurring ? `Recurring place: ${recurring.cases} cases at ${recurring.place} in ${recurring.windowDays} days.` : null,
    similar.length ? `${similar.length} open case(s) look like the same problem.` : null,
    cross ? `Other industries also report at ${cross.place}: ${Object.entries(cross.otherIndustries).map(([k, v]) => `${k.toLowerCase()} ×${v}`).join(', ')} (co-occurrence only).` : null,
  ].filter(Boolean);
  const best = routeEntry?.candidates[0];
  let rec = null;
  await tx(async (db) => {
    await addEvent(db, caseRow.id, { kind: 'AI_ANALYSIS', actorType: 'INDUSTRY', actorLabel: ENGINE_LABEL.INDUSTRY, message: lines.join(' '), data: { findings, confidence: 'MEDIUM', model: 'built-in' }, isPublic: false });
    if (best) {
      rec = await insertRec(db, caseRow.id, 'INDUSTRY', 'ROUTE', `Route "${caseRow.title}" to ${best.name}`,
        `${caseRow.independent_reports} independent voice(s), severity ${caseRow.severity}. ${best.why.join('; ')}.`,
        { entityId: best.entityId }, [{ type: 'candidates', list: routeEntry.candidates }], caseRow.independent_reports >= 5 ? 'HIGH' : 'MEDIUM');
    } else if (!caseRow.entity_id) {
      rec = await insertRec(db, caseRow.id, 'INDUSTRY', 'NOTE', `No ${caseRow.category.toLowerCase()} organisation can take "${caseRow.title}"`,
        'Every verified organisation in this industry is at capacity, or there is none. Unserved demand.', { text: 'Escalate: unserved demand in this industry.' }, [], 'HIGH');
    }
  });
  return { intel: x, findings, lines, rec, best };
}

export async function insertRec(db, caseId, source, kind, summary, reason, payload, evidence = [], confidence = 'MEDIUM') {
  return db.one(`INSERT INTO recommendations (case_id, source, kind, summary, reason, payload, evidence, confidence, risk)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
  [caseId, source, kind, summary, reason, payload, JSON.stringify(evidence), confidence, riskFor(kind)]);
}

/** Level 3: the routed organisation drafts its public acknowledgement. */
export async function organisationEngine(caseRow, entity) {
  const reports = await many(`SELECT count(*)::int AS n FROM signals WHERE case_id = $1`, [caseRow.id]);
  const text = fill(RESPONSES.ack, { org: entity.name, voices: caseRow.independent_reports, title: caseRow.title, place: caseRow.place });
  return tx(async (db) => {
    await addEvent(db, caseRow.id, {
      kind: 'AI_ANALYSIS', actorType: 'AGENT', actorLabel: ENGINE_LABEL.AGENT,
      message: `${caseRow.independent_reports} people reported this (${reports[0].n} reports); severity ${caseRow.severity}; no official response yet.`,
      data: { findings: { voices: caseRow.independent_reports, reports: reports[0].n }, confidence: 'MEDIUM', model: 'built-in' }, isPublic: false,
    });
    const rec = await insertRec(db, caseRow.id, 'AGENT', 'RESPONSE', `Acknowledge "${caseRow.title}" publicly`,
      `${caseRow.independent_reports} people are waiting for ${entity.name}.`, { text }, [{ type: 'voices', n: caseRow.independent_reports }]);
    return { rec, text };
  });
}

/** Level 1: Supreme reviews the case against the whole system. */
export async function supremeEngine(caseRow) {
  const summary = await answer(`case #${caseRow.case_no}`);
  const system = await one(`SELECT
    (SELECT count(*) FROM cases WHERE status NOT IN ('CLOSED','RESOLVED'))::int AS open_cases,
    (SELECT count(*) FROM cases WHERE category = $1 AND status NOT IN ('CLOSED','RESOLVED'))::int AS open_in_industry,
    (SELECT count(*) FROM cases WHERE lower(place) = lower($2) AND status NOT IN ('CLOSED','RESOLVED'))::int AS open_at_place,
    (SELECT count(*) FROM recommendations WHERE status = 'PENDING')::int AS pending`, [caseRow.category, caseRow.place ?? '']);
  const message = `${summary.answer} System context: ${system.open_cases} open cases (${system.open_in_industry} in ${caseRow.category.toLowerCase()}, ${system.open_at_place} at ${caseRow.place}); ${system.pending} recommendations await people.`;
  await tx((db) => addEvent(db, caseRow.id, { kind: 'AI_ANALYSIS', actorType: 'SUPREME', actorLabel: ENGINE_LABEL.SUPREME, message, data: { findings: system, confidence: 'HIGH', model: 'built-in' }, isPublic: false }));
  return { summary, system, message };
}
