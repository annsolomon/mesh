// Supreme — built-in grounded answer engine.
// Answers ONLY from structured, authorised NEXA data and always returns its sources.
// When an external Supreme AI is connected (agent_apps.kind='SUPREME' with query_url),
// the console forwards questions there first and falls back to this engine.
import { many, one } from '../db/pool.js';
import { pulse, responsiveness } from './pulse.js';
import { INDUSTRIES } from './lens.js';
import { config } from '../config.js';
import { industryIntelligence, systemIntelligence } from './industry.js';
import { hmacHex } from '../lib/crypto.js';
import { assertSafeTarget } from '../lib/egress.js';

export const SUPREME_ENGINE = 'nexa-supreme-grounded-v1';
const pct = (x) => `${Math.round(x * 100)}%`;
const pretty = (t) => t.charAt(0) + t.slice(1).toLowerCase();
const src = (type, id, label) => ({ type, id, label });

export async function answer(question) {
  const qn = String(question).toLowerCase();
  const topic = INDUSTRIES.find((t) => qn.includes(t.toLowerCase()) || qn.includes(t.toLowerCase().slice(0, 6)));
  const caseNo = qn.match(/case\s*#?\s*(\d+)/)?.[1];

  if (caseNo) {
    const c = await one(`SELECT c.*, e.name AS entity_name FROM cases c LEFT JOIN entities e ON e.id = c.entity_id WHERE case_no = $1`, [Number(caseNo)]);
    if (!c) return { answer: `There is no case #${caseNo}.`, sources: [], confidence: 'HIGH' };
    const ev = await many(`SELECT kind, message, created_at FROM case_events WHERE case_id = $1 ORDER BY id DESC LIMIT 5`, [c.id]);
    return {
      answer: `Case #${c.case_no} "${c.title}" is ${c.status.replace(/_/g, ' ').toLowerCase()} with ${c.independent_reports} independent report(s)`
        + `${c.entity_name ? `, routed to ${c.entity_name}` : ', not yet routed'}. Latest: ${ev.map((e) => e.message).slice(0, 3).join(' / ') || 'no updates'}.`,
      sources: [src('case', c.id, `Case #${c.case_no}`), ...ev.map((e, i) => src('case_event', `${c.id}:${i}`, e.kind))],
      confidence: 'HIGH',
    };
  }

  if (/unresolved|unheard|ignored|no response|not responded/.test(qn)) {
    const r = await responsiveness({ scope: topic ? { industry: topic } : {} });
    if (!r.unheard.length) return { answer: `No case${topic ? ` in ${topic.toLowerCase()}` : ''} has gone unanswered past the response window. Response rate is ${pct(r.responseRate)} across ${r.cases} cases.`, sources: [src('metric', 'responsiveness', 'Responsiveness')], confidence: 'HIGH' };
    return {
      answer: `${r.unheard.length} case(s) have no official response yet. The loudest: ${r.unheard.slice(0, 3).map((c) => `#${c.case_no} ${c.title} (${c.independent_reports} voices)`).join('; ')}.`,
      sources: r.unheard.map((c) => src('case', c.id, `Case #${c.case_no}`)), confidence: 'HIGH',
    };
  }

  if (/at risk|overdue|stuck|blocked|slow/.test(qn)) {
    const rows = await many(`SELECT id, case_no, title, status, updated_at FROM cases
      WHERE status IN ('ROUTED','ACKNOWLEDGED','IN_PROGRESS','BLOCKED') AND updated_at < now() - interval '24 hours'
      ${topic ? 'AND category = $1' : ''} ORDER BY updated_at ASC LIMIT 10`, topic ? [topic] : []);
    return {
      answer: rows.length
        ? `${rows.length} case(s) have had no progress for over a day: ${rows.slice(0, 4).map((c) => `#${c.case_no} ${c.title} (${c.status.toLowerCase()})`).join('; ')}.`
        : 'No open case has been idle for more than 24 hours.',
      sources: rows.map((c) => src('case', c.id, `Case #${c.case_no}`)), confidence: 'HIGH',
    };
  }

  if (/reopen/.test(qn)) {
    const rows = await many(`SELECT id, case_no, title FROM cases WHERE status = 'REOPENED' ORDER BY updated_at DESC LIMIT 10`);
    return { answer: rows.length ? `${rows.length} case(s) were reopened after people said the fix didn't work: ${rows.map((c) => `#${c.case_no} ${c.title}`).join('; ')}.` : 'No cases are currently reopened.', sources: rows.map((c) => src('case', c.id, `Case #${c.case_no}`)), confidence: 'HIGH' };
  }

  if (/gap|opportunit|undersuppl|capacity|recurring|systemic|duplicate|similar|hotspot|cross.?industry|root cause/.test(qn)) {
    if (topic) {
      const x = await industryIntelligence(topic);
      const a = x.algorithms;
      const parts = [
        `${pretty(topic)}: demand/supply gap ${a.demandSupply.gapScore} (${a.demandSupply.label}) — ${a.demandSupply.affected} people behind ${a.demandSupply.openCases} open case(s), ${a.demandSupply.organisations} verified organisation(s).`,
        a.recurring.length ? `Recurring places: ${a.recurring.slice(0, 3).map((r) => `${r.place} (${r.cases} cases${r.reopened ? `, ${r.reopened} reopened` : ''})`).join('; ')}.` : 'No recurring places.',
        a.similarCases.length ? `${a.similarCases.length} pair(s) of open cases look like the same problem, e.g. #${a.similarCases[0].a.caseNo} and #${a.similarCases[0].b.caseNo}.` : null,
        a.crossIndustry.length ? `Shares places with other industries at ${a.crossIndustry.slice(0, 3).map((h) => h.place).join(', ')} (co-occurrence, not causation).` : null,
      ].filter(Boolean);
      return {
        answer: parts.join(' '),
        sources: [src('metric', `intelligence:${topic}`, `${pretty(topic)} intelligence`),
          ...a.recurring.flatMap((r) => r.items.map((i) => src('case', i.id, `Case #${i.caseNo}`))).slice(0, 20)],
        confidence: a.demandSupply.affected >= 10 ? 'MEDIUM' : 'LOW',
      };
    }
    const x = await systemIntelligence();
    const gaps = x.industries.filter((i) => i.demandSupply.gapScore >= 0.4).sort((a, b) => b.demandSupply.gapScore - a.demandSupply.gapScore);
    return {
      answer: `${gaps.length ? `Undersupplied: ${gaps.slice(0, 4).map((g) => `${pretty(g.industry)} (${g.demandSupply.gapScore}, ${g.demandSupply.label})`).join(', ')}.` : 'No industry is undersupplied.'} `
        + `${x.crossIndustry.length ? `Cross-industry hotspots: ${x.crossIndustry.slice(0, 3).map((h) => `${h.place} (${Object.keys(h.industries).map(pretty).join(' + ')})`).join('; ')} — co-occurrence, not a cause.` : 'No place has cases from more than one industry.'}`,
      sources: [src('metric', 'intelligence:ALL', 'Industry intelligence, all industries')],
      confidence: 'MEDIUM',
    };
  }

  if (/peak|spike|trend|increas|rising|surge|pulse/.test(qn) || topic) {
    const p = await pulse({ window: '7d', topic });
    const movers = [...p.topics].sort((a, b) => b.momentum - a.momentum).slice(0, 3);
    const peakText = p.peaks.length
      ? `Detected ${p.peaks.length} peak(s); the latest had ${p.peaks.at(-1).voices} voices vs a baseline of ${p.peaks.at(-1).baseline}, driven by ${p.peaks.at(-1).drivers.map((d) => d.topic.toLowerCase()).join(', ') || 'mixed topics'}.`
      : 'No statistically unusual peak this week.';
    return {
      answer: `${topic ? `${topic.charAt(0) + topic.slice(1).toLowerCase()}: ` : ''}${p.totals.voices} distinct voices this week. ${peakText}`
        + (movers.length ? ` Fastest-growing: ${movers.map((m) => `${m.topic.toLowerCase()} (${m.momentum >= 0 ? '+' : ''}${pct(m.momentum)})`).join(', ')}.` : ''),
      sources: [src('metric', 'pulse', 'Opinion pulse, 7 days'), ...p.peaks.map((pk) => src('peak', String(pk.bucket), 'Peak bucket'))],
      confidence: p.totals.voices >= 20 ? 'MEDIUM' : 'LOW',
    };
  }

  // default: system overview
  const o = await one(`SELECT
    (SELECT count(*) FROM posts WHERE created_at > now() - interval '24 hours')::int AS posts24,
    (SELECT count(*) FROM signals WHERE created_at > now() - interval '24 hours')::int AS signals24,
    (SELECT count(*) FROM cases WHERE status NOT IN ('CLOSED','RESOLVED'))::int AS open_cases,
    (SELECT count(*) FROM recommendations WHERE status = 'PENDING')::int AS pending`);
  if (!o.posts24 && !o.open_cases) return { answer: "I don't have enough authorised information to answer that yet.", sources: [], confidence: 'LOW' };
  return {
    answer: `In the last 24 hours: ${o.posts24} posts and ${o.signals24} signals. ${o.open_cases} cases are open and ${o.pending} AI recommendations await human review. Ask about peaks, unresolved cases, reopened cases, a topic, or "case #N".`,
    sources: [src('metric', 'overview', 'System overview')], confidence: 'HIGH',
  };
}

/** Forward to an external Supreme AI if configured; otherwise the built-in engine. */
export async function ask(question, { fetchImpl = fetch } = {}) {
  const app = await one(`SELECT id, name, query_url, webhook_secret FROM agent_apps WHERE kind = 'SUPREME' AND status = 'ACTIVE' AND query_url IS NOT NULL ORDER BY last_seen_at DESC NULLS LAST, created_at DESC LIMIT 1`);
  if (app) {
    try {
      await assertSafeTarget(app.query_url);
      const body = JSON.stringify({ question, context: { apiBase: '/graph/v1', hint: 'Use your Graph API token to fetch sources.' } });
      const res = await fetchImpl(app.query_url, {
        method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(config.supremeQueryTimeoutMs),
        headers: { 'content-type': 'application/json', 'x-nexa-signature-256': `sha256=${hmacHex(app.webhook_secret ?? '', body)}` },
      });
      if (res.ok) {
        const data = await res.json();
        if (typeof data?.answer === 'string') {
          return { answer: data.answer, sources: Array.isArray(data.sources) ? data.sources.slice(0, 50) : [], confidence: data.confidence ?? 'MEDIUM', engine: `external:${app.name}`, generatedAt: new Date().toISOString() };
        }
      }
    } catch { /* fall through to grounded engine */ }
    const fallback = await answer(question);
    return { ...fallback, engine: SUPREME_ENGINE, fallbackFrom: app.name, generatedAt: new Date().toISOString() };
  }
  return { ...(await answer(question)), engine: SUPREME_ENGINE, generatedAt: new Date().toISOString() };
}
