// Accounts and accountability in the console.
//   Organisation panel: Tags · Surveys · Reports to Supreme · Supreme briefs · Audit · Industry AI settings
//   Admin (Supreme):    Accountability — every account, its reports, briefs and audit findings
import { h, clear, get, post, patch, act, toast, pretty, pct, ago, statusTag } from './lib.js';

const header = (title, ...right) => h('div', { class: 'head' }, h('h2', { class: 'grow' }, title), ...right);
const n = (v) => (v == null ? '–' : Number(v).toLocaleString());
const KIND_LABEL = { COMPANY: 'Company', NGO: 'NGO', GOVERNMENT: 'Government office', REPRESENTATIVE: 'Public representative', ORGANIZATION: 'Organisation' };
const STATUS = {
  on_track: ['ok', 'On track'], needs_attention: ['warn', 'Needs attention'], failing: ['danger', 'Failing'], quiet: ['', 'Quiet period'],
};
const reviewTag = (r) => { const [tone, label] = STATUS[r?.status] ?? ['', 'Not reviewed']; return h('span', { class: `chip ${tone}` }, label, r?.score != null ? ` · ${r.score}` : ''); };
const sevChip = (s) => h('span', { class: `chip ${s === 'FAIL' ? 'danger' : s === 'WARN' ? 'warn' : ''}` }, s === 'FAIL' ? 'Fail' : s === 'WARN' ? 'Warning' : 'Note');
const CHECK_LABEL = {
  unanswered_case: 'No answer yet', late_answer: 'Answered late', promise_missed: 'Promise missed', copy_paste: 'Same words on many cases',
  disputed_fix: 'Fix disputed by the people', reopened: 'Reopened', stalled: 'No update for a week', unanswered_tag: 'Tag not answered',
};

const METRICS = [
  ['cases_received', 'Cases matched to you'], ['cases_answered', 'Of those, answered'], ['median_hours_to_respond', 'Median hours to first answer'],
  ['cases_marked_fixed', 'Marked fixed'], ['fixes_confirmed_by_people', 'Fixes confirmed by the people'], ['fixes_disputed_by_people', 'Fixes disputed by the people'],
  ['cases_reopened', 'Reopened'], ['open_now', 'Open now'], ['unanswered_now', 'Waiting for a first answer now'],
  ['tags_received', 'Tags received'], ['tags_answered', 'Tags answered'], ['median_hours_to_reply', 'Median hours to reply to a tag'],
  ['surveys_started', 'Surveys started'], ['survey_answers', 'Survey answers'], ['ai_proposals', 'Industry AI proposals'],
  ['ai_proposals_approved', 'Approved by you'], ['ai_drafted_replies', 'Replies written by the AI'], ['audit_fail_open', 'Open audit failures'], ['audit_warn_open', 'Open audit warnings'],
];
const metricsTable = (m) => h('table', { class: 'ledger' }, h('tbody', {}, METRICS.map(([k, label]) => h('tr', {}, h('td', {}, label), h('td', { class: 'num' }, n(m[k]))))));

function reviewBlock(r) {
  if (!r) return h('div', { class: 'muted' }, 'Not reviewed yet.');
  return h('div', { class: 'stack' },
    h('div', { class: 'row' }, reviewTag(r)),
    r.findings?.length ? h('div', {}, h('strong', {}, 'Findings'), h('ul', {}, r.findings.map((x) => h('li', {}, x)))) : null,
    r.strengths?.length ? h('div', {}, h('strong', {}, 'Strengths'), h('ul', {}, r.strengths.map((x) => h('li', {}, x)))) : null,
    r.asks?.length ? h('div', {}, h('strong', {}, 'Supreme asks'), h('ul', {}, r.asks.map((x) => h('li', {}, x)))) : null);
}

const auditRow = (f, ctx) => h('div', { class: 'audit-row' },
  sevChip(f.severity),
  h('div', { class: 'grow' }, h('strong', {}, CHECK_LABEL[f.check_name] ?? f.check_name), h('div', { class: 'small' }, f.detail),
    h('div', { class: 'small muted' }, `${ago(f.created_at)}${f.cleared_at ? ` · cleared ${ago(f.cleared_at)}` : ''}${f.entity_name ? ` · ${f.entity_name}` : ''}`)),
  f.case_id ? h('button', { class: 'btn ghost sm', onclick: () => ctx.go('case', f.case_id) }, `Case #${f.case_no}`) : null);

// ── organisation panel ────────────────────────────────────────────────
export function tagCard(t, ctx) {
  const box = h('textarea', { placeholder: 'Reply publicly as your account' });
  return h('div', { class: 'card stack' },
    h('div', { class: 'row' }, h('strong', {}, `@${t.author_handle ?? 'someone'}`), t.signal_suggested ? h('span', { class: 'chip warn' }, 'Looks like a problem') : null,
      h('span', { class: 'small muted', style: { marginLeft: 'auto' } }, ago(t.tagged_at))),
    h('div', {}, t.content),
    t.place ? h('div', { class: 'small muted' }, `📍 ${t.place}`) : null,
    t.answered_at
      ? h('div', { class: 'reply-quote' }, h('div', { class: 'small muted' }, `You replied ${ago(t.answered_at)}`), t.answer)
      : [box, h('button', { class: 'btn violet sm', style: { alignSelf: 'flex-start' }, onclick: (e) => act(e.currentTarget, () => post(`/verified/posts/${t.post_id}/reply`, { text: box.value }), 'Reply published').then((o) => o && ctx.go('tags')) }, 'Reply')]);
}

function surveyBuilder(ctx) {
  const title = h('input', { placeholder: 'What do you want to know?' });
  const desc = h('input', { placeholder: 'One line of context (optional)' });
  const place = h('input', { placeholder: 'Only people who posted from this place (optional)' });
  const qs = h('div', { class: 'stack' });
  const addQ = (type) => {
    const text = h('input', { placeholder: type === 'CHOICE' ? 'Question with options' : type === 'RATING' ? 'Question rated 1–5' : 'Open question' });
    const opts = type === 'CHOICE' ? h('input', { placeholder: 'Options, separated by commas' }) : null;
    const row = h('div', { class: 'card stack q' }, h('div', { class: 'row' }, h('span', { class: 'chip' }, pretty(type)),
      h('button', { class: 'btn ghost sm', style: { marginLeft: 'auto' }, onclick: () => row.remove() }, 'Remove')), text, opts);
    row.read = () => ({ type, text: text.value, ...(opts ? { options: opts.value.split(',').map((s) => s.trim()).filter(Boolean) } : {}) });
    qs.append(row);
  };
  addQ('CHOICE');
  return h('div', { class: 'card stack' }, h('h3', {}, 'New survey'), title, desc,
    qs,
    h('div', { class: 'row' }, h('button', { class: 'btn ghost sm', onclick: () => addQ('CHOICE') }, '+ Options'), h('button', { class: 'btn ghost sm', onclick: () => addQ('RATING') }, '+ Rating'), h('button', { class: 'btn ghost sm', onclick: () => addQ('TEXT') }, '+ Open answer')),
    place,
    h('button', { class: 'btn violet', onclick: (e) => act(e.currentTarget, () => post('/verified/surveys', {
      title: title.value, description: desc.value, audience: place.value ? { place: place.value } : {},
      questions: [...qs.children].map((c) => c.read()),
    }), 'Survey started').then((o) => o && ctx.go('surveys')) }, 'Start survey'),
    h('div', { class: 'small muted' }, 'People answer in the NEXA app. Each person counts once, and you only ever see totals.'));
}

function resultsView(r) {
  return h('div', { class: 'stack' }, r.results.map((q) => h('div', { class: 'card stack' },
    h('div', { class: 'row between' }, h('strong', {}, q.text), h('span', { class: 'small muted' }, `${q.answered} answered`)),
    q.type === 'CHOICE' ? h('div', { class: 'barlist' }, Object.entries(q.counts).map(([k, v]) => h('div', { class: 'bl-row' },
      h('div', { class: 'bl-label' }, k), h('div', { class: 'bl-bar' }, h('div', { style: { width: `${q.answered ? (v / q.answered) * 100 : 0}%` } })), h('div', { class: 'bl-val' }, v)))) : null,
    q.type === 'RATING' ? h('div', {}, h('div', { class: 'kpi-v' }, q.average ?? '–'), h('div', { class: 'small muted' }, `1★ ${q.distribution[0]} · 2★ ${q.distribution[1]} · 3★ ${q.distribution[2]} · 4★ ${q.distribution[3]} · 5★ ${q.distribution[4]}`)) : null,
    q.type === 'TEXT' ? (q.latest.length ? h('ul', {}, q.latest.map((t) => h('li', {}, t))) : h('div', { class: 'muted' }, 'No answers yet.')) : null)));
}

export const orgAccountViews = {
  tags: {
    nav: 'Tags', icon: '@', badge: 'open_tags',
    async render(ctx) {
      let status = 'open';
      const list = h('div', { class: 'stack' });
      const tabs = h('div', { class: 'tabs' });
      const load = async () => {
        clear(tabs).append(...[['open', 'Waiting for a reply'], ['answered', 'Answered'], ['all', 'All']].map(([k, l]) => h('button', { class: status === k ? 'on' : '', onclick: () => { status = k; load(); } }, l)));
        const d = await get(`/verified/mentions?status=${status}`);
        clear(list).append(...(d.items.length ? d.items.map((t) => tagCard(t, ctx)) : [h('div', { class: 'empty' }, status === 'open' ? 'No tags waiting. People reach you by writing @' + ctx.org.entity.handle + ' in a post.' : 'Nothing here.')]));
      };
      await load();
      return h('div', {}, header('Tags', h('span', { class: 'chip' }, `@${ctx.org.entity.handle}`)),
        h('div', { class: 'section small muted' }, 'Posts that tag your account. Your Industry AI drafts replies in Approvals; you can also reply here. Replies appear under your account name.'),
        tabs, h('div', { class: 'section' }, list));
    },
  },

  surveys: {
    nav: 'Surveys', icon: '?',
    async render(ctx, arg) {
      if (arg) {
        const r = await get(`/verified/surveys/${arg}`);
        return h('div', {}, header(r.survey.title, h('button', { class: 'btn ghost sm', onclick: () => ctx.go('surveys') }, 'All surveys'),
          r.survey.status === 'OPEN' ? h('button', { class: 'btn sm', onclick: (e) => act(e.currentTarget, () => post(`/verified/surveys/${arg}/close`), 'Closed').then((o) => o && ctx.go('surveys', arg)) }, 'Close survey') : null),
        h('div', { class: 'section row' }, statusTag(r.survey.status), h('span', { class: 'chip' }, `${r.responses} people answered`), h('span', { class: 'chip' }, r.survey.source === 'AGENT' ? 'Proposed by your Industry AI' : 'Started by you'),
          r.survey.closesAt ? h('span', { class: 'small muted' }, `closes ${new Date(r.survey.closesAt).toLocaleDateString()}`) : null),
        h('div', { class: 'section' }, resultsView(r)));
      }
      const d = await get('/verified/surveys');
      return h('div', {}, header('Surveys'),
        h('div', { class: 'section grid g2' }, surveyBuilder(ctx),
          h('div', { class: 'stack' }, d.items.length ? d.items.map((s) => h('button', { class: 'card stack survey-row', onclick: () => ctx.go('surveys', s.id) },
            h('div', { class: 'row' }, statusTag(s.status), h('span', { class: 'small muted', style: { marginLeft: 'auto' } }, ago(s.createdAt))),
            h('strong', {}, s.title), h('div', { class: 'small muted' }, `${s.responses} answers · ${s.questions.length} question(s)${s.audience?.caseId ? ' · people on one case' : s.audience?.place ? ` · ${s.audience.place}` : ' · everyone'}`)))
            : h('div', { class: 'empty' }, 'No surveys yet.'))));
    },
  },

  reports: {
    nav: 'Reports to Supreme', icon: '↗',
    async render(ctx) {
      const [preview, list] = await Promise.all([get('/verified/reports/preview?days=7'), get('/verified/reports')]);
      const narrative = h('textarea', { placeholder: 'What did you do this week, what is blocked, what is next? Supreme reads this next to the numbers.' });
      return h('div', {}, header('Reports to Supreme'),
        h('div', { class: 'section small muted' }, 'NEXA computes the numbers; you (or your Industry AI) add the story. Supreme reviews every report with the same rules for every account.'),
        h('div', { class: 'section grid g2' },
          h('div', { class: 'card stack' }, h('h3', {}, 'This week so far'), metricsTable(preview.metrics), h('h3', {}, 'What Supreme would say now'), reviewBlock(preview.review)),
          h('div', { class: 'card stack' }, h('h3', {}, 'Send this week\'s report'), narrative,
            h('button', { class: 'btn violet', onclick: (e) => act(e.currentTarget, () => post('/verified/reports', { days: 7, narrative: narrative.value }), 'Report sent to Supreme').then((o) => o && ctx.go('reports')) }, 'Send to Supreme'))),
        h('div', { class: 'section stack' }, h('h2', {}, 'Sent'), list.items.length ? list.items.map((r) => h('details', { class: 'card' },
          h('summary', { class: 'row' }, h('strong', {}, `${new Date(r.periodStart).toLocaleDateString()} – ${new Date(r.periodEnd).toLocaleDateString()}`), reviewTag(r.review),
            h('span', { class: 'small muted' }, r.reviewSource === 'SUPREME' ? 'reviewed by Supreme AI' : 'reviewed by Supreme rules'), h('span', { class: 'small muted', style: { marginLeft: 'auto' } }, `${r.source === 'AGENT' ? 'sent by your Industry AI' : 'sent by you'} · ${ago(r.createdAt)}`)),
          h('div', { class: 'grid g2', style: { marginTop: '10px' } }, h('div', {}, r.narrative ? h('p', {}, r.narrative) : h('p', { class: 'muted' }, 'No narrative.'), metricsTable(r.metrics)), reviewBlock(r.review))))
          : h('div', { class: 'empty' }, 'No reports sent yet.')));
    },
  },

  briefs: {
    nav: 'Supreme briefs', icon: '✉', badge: 'unread_briefs',
    async render(ctx) {
      const d = await get('/verified/briefs');
      for (const b of d.items.filter((x) => !x.read_at)) post(`/verified/briefs/${b.id}/read`).catch(() => {});
      const caseList = (items, empty) => (items?.length ? h('div', { class: 'stack' }, items.map((c) => h('button', { class: 'unheard', onclick: () => ctx.go('case', c.id) },
        h('span', { class: 'u-voices' }, c.independent_reports ?? ''), h('span', { class: 'u-title' }, `#${c.case_no} ${c.title}`), h('span', { class: 'muted small' }, c.place ?? pretty(c.status ?? ''))))) : h('div', { class: 'muted small' }, empty));
      return h('div', {}, header('Briefs from Supreme'),
        h('div', { class: 'section small muted' }, 'Supreme sends every account a brief: what was matched to you, what is waiting, what its audit found, and what it asks of you.'),
        h('div', { class: 'section stack' }, d.items.length ? d.items.map((b, i) => h('details', { class: 'card', open: i === 0 },
          h('summary', { class: 'row' }, h('strong', {}, new Date(b.created_at).toLocaleString()), b.read_at ? null : h('span', { class: 'chip warn' }, 'New'),
            h('span', { class: 'small muted' }, b.source === 'SUPREME' ? 'from the Supreme AI' : 'from Supreme')),
          h('p', {}, b.summary),
          b.content.fromSupreme ? h('div', { class: 'reply-quote' }, h('strong', {}, 'Note from Supreme: '), b.content.fromSupreme) : null,
          b.content.asks?.length ? h('div', { class: 'card stack' }, h('h3', {}, 'Supreme asks you to'), h('ul', {}, b.content.asks.map((a) => h('li', {}, a)))) : null,
          h('div', { class: 'grid g2' },
            h('div', { class: 'stack' }, h('h3', {}, 'Matched to you'), caseList(b.content.matchedToYou, 'Nothing new.')),
            h('div', { class: 'stack' }, h('h3', {}, 'Waiting for your first answer'), caseList(b.content.waitingForYou, 'Nothing waiting.'))),
          b.content.auditFindings?.length ? h('div', { class: 'stack' }, h('h3', {}, 'Audit findings'), b.content.auditFindings.map((f) => auditRow(f, ctx))) : null,
          h('div', { class: 'small muted' }, [
            `Tags: ${b.content.tags?.received ?? 0} received, ${b.content.tags?.unanswered ?? 0} unanswered`,
            b.content.surveys?.length ? `Surveys: ${b.content.surveys.map((s) => `${s.title} (${s.responses})`).join(', ')}` : null,
            b.content.lastReview ? `Last review: ${STATUS[b.content.lastReview.status]?.[1] ?? '–'}` : 'No report reviewed yet',
            b.content.sector ? `Your sector: ${pretty(b.content.sector.trend)}, ${b.content.sector.openCases} open cases` : null,
          ].filter(Boolean).join(' · '))))
          : h('div', { class: 'empty' }, 'No briefs yet. Supreme sends one every day.')));
    },
  },

  audit: {
    nav: 'Audit', icon: '⚑', badge: 'audit_open',
    async render(ctx) {
      const [open, all] = await Promise.all([get('/verified/audits'), get('/verified/audits?cleared=true')]);
      const cleared = all.items.filter((f) => f.cleared_at);
      return h('div', {}, header('How Supreme audits your answers'),
        h('div', { class: 'section small muted' }, 'Every public answer is checked the same way for every account: first answers within 24 h, promises kept, updates at least weekly, fixes the people agree with, tags answered, and no copy-paste. Findings clear when the problem is fixed; history stays.'),
        h('div', { class: 'section stack' }, h('h2', {}, `Open (${open.items.length})`), open.items.length ? open.items.map((f) => auditRow(f, ctx)) : h('div', { class: 'empty' }, 'Nothing open. Well done.')),
        cleared.length ? h('div', { class: 'section stack' }, h('h2', {}, 'Cleared'), cleared.slice(0, 30).map((f) => auditRow(f, ctx))) : null);
    },
  },
};

/** Industry AI settings shown on the organisation's AI page. */
export function autopublishCard(entity, reload) {
  const box = h('input', { type: 'checkbox', checked: Boolean(entity.ai_autopublish) });
  return h('div', { class: 'card stack' }, h('h3', {}, 'Let your Industry AI publish on its own'),
    h('label', { class: 'check' }, box, 'Publish the AI\'s replies to tags and its case responses without waiting for me'),
    h('div', { class: 'small muted' }, 'Off by default. When on, those posts are labelled "written by AI" and Supreme audits every one. Surveys, status changes and routing always wait for a person.'),
    h('button', { class: 'btn sm', style: { alignSelf: 'flex-start' }, onclick: (e) => act(e.currentTarget, () => patch('/verified/settings', { aiAutopublish: box.checked }), 'Saved').then((o) => o && reload()) }, 'Save'));
}

// ── admin: Supreme accountability ─────────────────────────────────────
async function accountDetail(ctx, id) {
  const d = await get(`/admin/accountability/${id}`);
  const a = d.account;
  return h('div', {}, header(a.name, h('button', { class: 'btn ghost sm', onclick: () => ctx.go('accountability') }, 'All accounts'),
    h('button', { class: 'btn sm', onclick: (e) => act(e.currentTarget, () => post('/admin/briefs/send', { entityId: a.id }), 'Brief sent') }, 'Send a brief now')),
  h('div', { class: 'section row' }, h('span', { class: 'chip' }, KIND_LABEL[a.kind]), h('span', { class: 'chip' }, pretty(a.industry)), h('span', { class: 'chip' }, `@${a.handle}`),
    a.service_area ? h('span', { class: 'small muted' }, a.service_area) : null, a.ai_autopublish ? h('span', { class: 'chip warn' }, 'AI publishes on its own') : null),
  h('div', { class: 'section grid g2' },
    h('div', { class: 'stack' }, h('h2', {}, 'Reports'), d.reports.length ? d.reports.map((r) => h('details', { class: 'card' },
      h('summary', { class: 'row' }, h('strong', {}, new Date(r.createdAt).toLocaleDateString()), reviewTag(r.review)),
      r.narrative ? h('p', {}, r.narrative) : null, metricsTable(r.metrics), reviewBlock(r.review))) : h('div', { class: 'muted' }, 'No reports yet.')),
    h('div', { class: 'stack' }, h('h2', {}, 'Briefs sent'), d.briefs.length ? d.briefs.map((b) => h('div', { class: 'card' },
      h('div', { class: 'small muted' }, `${ago(b.created_at)} · ${b.read_at ? 'read' : 'unread'}`), h('div', {}, b.summary))) : h('div', { class: 'muted' }, 'No briefs yet.'))),
  h('div', { class: 'section stack' }, h('h2', {}, 'Audit'), d.audits.length ? d.audits.map((f) => auditRow(f, ctx)) : h('div', { class: 'muted' }, 'No findings.')),
  h('div', { class: 'section grid g2' },
    h('div', { class: 'stack' }, h('h2', {}, 'Tags'), d.mentions.length ? d.mentions.slice(0, 10).map((t) => h('div', { class: 'card' },
      h('div', { class: 'small muted' }, `${ago(t.tagged_at)} · ${t.answered_at ? 'answered' : 'not answered'}`), h('div', {}, t.content))) : h('div', { class: 'muted' }, 'None.')),
    h('div', { class: 'stack' }, h('h2', {}, 'Surveys'), d.surveys.length ? d.surveys.map((s) => h('div', { class: 'card row between' }, h('span', {}, s.title), h('span', { class: 'small muted' }, `${s.responses} answers · ${pretty(s.status)}`))) : h('div', { class: 'muted' }, 'None.'))),
  );
}

export const adminAccountViews = {
  accountability: {
    nav: 'Accountability', icon: '⚖', wide: true,
    async render(ctx, arg) {
      if (arg) return accountDetail(ctx, arg);
      const d = await get('/admin/accountability?days=30');
      const counts = d.accounts.reduce((acc, a) => ({ ...acc, [a.review.status]: (acc[a.review.status] ?? 0) + 1 }), {});
      return h('div', {}, header('Accountability',
        h('button', { class: 'btn ghost sm', onclick: (e) => act(e.currentTarget, () => post('/admin/audits/run'), 'Audit finished').then((o) => o && ctx.go('accountability', null)) }, 'Run audit now'),
        h('button', { class: 'btn violet sm', onclick: (e) => act(e.currentTarget, () => post('/admin/briefs/send', { days: 7 }), 'Briefs sent to every account') }, 'Send briefs to all')),
      h('div', { class: 'section small muted' }, 'Supreme\'s view of every account over 30 days — companies, NGOs, government offices and public representatives are held to the same rules. Scores measure responsiveness and follow-through, never opinions or politics.'),
      h('div', { class: 'kpis' },
        h('div', { class: 'kpi' }, h('div', { class: 'kpi-v' }, n(d.accounts.length)), h('div', { class: 'kpi-l' }, 'Accounts')),
        h('div', { class: 'kpi' }, h('div', { class: 'kpi-v' }, n(d.accounts.filter((a) => a.has_ai).length)), h('div', { class: 'kpi-l' }, 'With an Industry AI')),
        h('div', { class: 'kpi' }, h('div', { class: 'kpi-v' }, n(counts.on_track ?? 0)), h('div', { class: 'kpi-l' }, 'On track')),
        h('div', { class: 'kpi attn' }, h('div', { class: 'kpi-v' }, n(counts.needs_attention ?? 0)), h('div', { class: 'kpi-l' }, 'Need attention')),
        h('div', { class: 'kpi alert' }, h('div', { class: 'kpi-v' }, n(counts.failing ?? 0)), h('div', { class: 'kpi-l' }, 'Failing')),
        h('div', { class: 'kpi' }, h('div', { class: 'kpi-v' }, n(counts.quiet ?? 0)), h('div', { class: 'kpi-l' }, 'Quiet'))),
      h('div', { class: 'section scroll-x' }, h('table', { class: 'ledger board' },
        h('thead', {}, h('tr', {}, ['Account', 'Type', 'Status', 'Cases', 'Answered', 'Median h', 'Disputed', 'Tags answered', 'Survey answers', 'Open audit', 'Last report', 'Industry AI'].map((x) => h('th', {}, x)))),
        h('tbody', {}, d.accounts.map((a) => {
          const m = a.metrics;
          return h('tr', { class: 'clickable', onclick: () => ctx.go('accountability', a.id) },
            h('td', {}, h('strong', {}, a.name), h('div', { class: 'small muted' }, `@${a.handle} · ${pretty(a.industry)}`)),
            h('td', {}, KIND_LABEL[a.kind]), h('td', {}, reviewTag(a.review)),
            h('td', { class: 'num' }, n(m.cases_received)), h('td', { class: 'num' }, m.cases_received ? pct(m.cases_answered / m.cases_received) : '–'),
            h('td', { class: 'num' }, n(m.median_hours_to_respond)), h('td', { class: 'num' }, n(m.fixes_disputed_by_people)),
            h('td', { class: 'num' }, `${n(m.tags_answered)}/${n(m.tags_received)}`), h('td', { class: 'num' }, n(m.survey_answers)),
            h('td', { class: 'num' }, `${m.audit_fail_open ? `${m.audit_fail_open} fail · ` : ''}${n(m.audit_warn_open)} warn`),
            h('td', {}, a.last_report ? ago(a.last_report) : h('span', { class: 'muted' }, 'never')),
            h('td', {}, a.has_ai ? h('span', { class: 'chip ok' }, a.ai_autopublish ? 'Connected · publishes' : 'Connected') : h('span', { class: 'muted' }, 'Not connected')));
        })))));
    },
  },
};
