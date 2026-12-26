// The "brain" of an organisation agent. Replace this with your own AI.
//
// Contract: think(caseDetail, ctx) → {
//   analysis?: { summary, findings?, confidence? },            // internal, labelled as AI
//   recommendations?: [{ kind, summary, reason?, payload?, evidence?, confidence? }]
// }
// If AGENT_BRAIN_URL is set, the case is POSTed there as JSON and the reply must use the
// same shape — that is how an external model (e.g. the ZIP dropped in agents/org-agent/)
// plugs in without touching this file.

const SEVERITY_RANK = { LOW: 0, MODERATE: 1, HIGH: 2, CRITICAL: 3 };

export async function think(c, ctx) {
  if (process.env.AGENT_BRAIN_URL) {
    try {
      const res = await fetch(process.env.AGENT_BRAIN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ case: c, organisation: ctx.entity, event: ctx.event }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`brain returned HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      // a broken or unreachable brain must not leave people waiting: fall back to the rules
      console.log(JSON.stringify({ ts: new Date().toISOString(), agent: 'reference', event: 'brain_failed', message: e.message }));
    }
  }
  return rules(c, ctx);
}

/** Deterministic fallback so the loop works end-to-end before a real model is connected. */
export function rules(c, ctx) {
  const reports = c.reports ?? [];
  const times = reports.map((r) => new Date(r.created_at).getTime()).filter(Number.isFinite).sort((a, b) => a - b);
  const spanH = times.length > 1 ? Math.round((times.at(-1) - times[0]) / 36e5) : 0;
  const worst = reports.reduce((m, r) => (SEVERITY_RANK[r.severity] > SEVERITY_RANK[m] ? r.severity : m), 'LOW');
  const hasResponse = (c.timeline ?? []).some((e) => e.kind === 'RESPONSE');
  const place = c.place ? ` at ${c.place}` : '';
  const org = ctx.entity?.name ?? 'our team';
  // distinct people, not raw report count (one person reporting twice is one voice)
  const voices = c.independentReports ?? c.independent_reports ?? reports.length;
  const people = `${voices} ${voices === 1 ? 'person' : 'people'}`;

  const out = {
    analysis: {
      summary: `${people} reported this${place} (${reports.length} report(s) over ${spanH}h); worst reported severity ${worst}. `
        + (hasResponse ? 'An official response already exists.' : 'No official response yet.'),
      findings: { voices, reports: reports.length, spanHours: spanH, worstSeverity: worst, status: c.status },
      confidence: voices >= 3 ? 'MEDIUM' : 'LOW',
    },
    recommendations: [],
  };

  if (!hasResponse && ['ROUTED', 'REOPENED'].includes(c.status)) {
    out.recommendations.push({
      kind: 'RESPONSE',
      summary: `Acknowledge "${c.title}" publicly`,
      reason: `${people} reported this and nobody from ${org} has responded yet.`,
      payload: {
        text: `${org} is aware that ${people} reported "${c.title}"${place}. `
          + 'A team is reviewing it and we will post the next update here within 24 hours.',
      },
      evidence: [{ type: 'signals', count: reports.length, voices }],
      confidence: 'MEDIUM',
    });
  }
  if (c.status === 'REOPENED') {
    out.recommendations.push({
      kind: 'STATUS_CHANGE',
      summary: 'Resume work on the reopened case',
      reason: 'The community said the previous fix did not work.',
      payload: { to: 'IN_PROGRESS' },
      confidence: 'MEDIUM',
    });
  }
  return out;
}

// ── tags and reports ──────────────────────────────────────────────────
async function askBrain(body) {
  if (!process.env.AGENT_BRAIN_URL) return null;
  try {
    const res = await fetch(process.env.AGENT_BRAIN_URL, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`brain returned HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    console.log(JSON.stringify({ ts: new Date().toISOString(), agent: 'reference', event: 'brain_failed', kind: body.kind, message: e.message }));
    return null;
  }
}

/** A reply to a post that tagged the account → { text, summary, confidence } or null (no reply). */
export async function thinkReply(post, ctx) {
  const fromBrain = await askBrain({ kind: 'reply', post, organisation: ctx.entity });
  if (fromBrain?.reply?.text) return fromBrain.reply;
  if (fromBrain && fromBrain.reply === null) return null;
  const org = ctx.entity?.name ?? 'our team';
  const where = post.place ? ` at ${post.place}` : '';
  if (post.intent === 'PRAISE') {
    return { text: `Thank you — we will pass this on to the team at ${org}.`, summary: 'Thank the person', confidence: 'MEDIUM' };
  }
  if (post.signal_suggested || ['COMPLAINT', 'REQUEST', 'WARNING'].includes(post.intent)) {
    return {
      text: `Thanks for tagging ${org}. We have logged this${where} and will reply here with next steps. If it is urgent, please also report it in NEXA so everyone affected can follow it.`,
      summary: 'Acknowledge the problem and point to a report', confidence: 'MEDIUM',
    };
  }
  return { text: `Thanks for reaching out to ${org} — we have seen your post.`, summary: 'Acknowledge the tag', confidence: 'LOW' };
}

/** The narrative next to NEXA's numbers in a progress report. */
export async function thinkReport(metrics, ctx) {
  const fromBrain = await askBrain({ kind: 'report', metrics, organisation: ctx.entity });
  if (fromBrain?.narrative) return String(fromBrain.narrative);
  const m = metrics;
  const parts = [
    `This period ${m.cases_received} case(s) were matched to us and we answered ${m.cases_answered}` + (m.median_hours_to_respond != null ? ` (median ${m.median_hours_to_respond} h to first answer).` : '.'),
    m.cases_marked_fixed ? `We marked ${m.cases_marked_fixed} fixed; ${m.fixes_confirmed_by_people} were confirmed by the people who reported them and ${m.fixes_disputed_by_people} were disputed.` : null,
    m.tags_received ? `We were tagged ${m.tags_received} time(s) and replied to ${m.tags_answered}.` : null,
    m.survey_answers ? `${m.survey_answers} people answered our surveys.` : null,
    m.unanswered_now ? `${m.unanswered_now} case(s) are still waiting for a first answer — that is our priority next.` : `Nothing is waiting for a first answer.`,
    m.audit_fail_open || m.audit_warn_open ? `Supreme's audit has ${m.audit_fail_open} open failure(s) and ${m.audit_warn_open} warning(s) for us; we are working through them.` : null,
  ];
  return parts.filter(Boolean).join(' ');
}
