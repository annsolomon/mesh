// Verified-organisation panel: only this organisation's cases and AI agent.
import { h, clear, get, post, patch, act, pretty, ago, statusTag, sevTag, demoTag, stat, pulseBlock, responsivenessBlock, timeline } from './lib.js';
import { appCard, caseRow, recCard, showCredentials } from './admin.js';
import { autopublishCard, orgAccountViews } from './accounts.js';

const header = (title, ...right) => h('div', { class: 'head' }, h('h2', { class: 'grow' }, title), ...right);

// What an organisation may move its own case into (server enforces the same rules).
const ORG_NEXT = {
  ROUTED: ['ACKNOWLEDGED'],
  ACKNOWLEDGED: ['IN_PROGRESS', 'BLOCKED'],
  IN_PROGRESS: ['ACTION_TAKEN', 'BLOCKED'],
  BLOCKED: ['IN_PROGRESS'],
  ACTION_TAKEN: ['MONITORING', 'RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED'],
  MONITORING: ['RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED'],
  PARTIALLY_RESOLVED: ['IN_PROGRESS'],
  REOPENED: ['IN_PROGRESS'],
};

async function orgCase(ctx, id) {
  const d = await get(`/verified/cases/${id}`);
  const c = d.case;
  const reload = () => ctx.go('case', id);
  const next = d.readOnly ? [] : (ORG_NEXT[c.status] ?? []);
  const statusSel = h('select', {}, next.map((s) => h('option', { value: s }, pretty(s))));
  const statusMsg = h('input', { placeholder: 'What changed? (shown publicly)' });
  const kind = h('select', {},
    h('option', { value: 'RESPONSE' }, 'Official response (public)'),
    h('option', { value: 'ACTION' }, 'Action taken (public)'),
    h('option', { value: 'NOTE' }, 'Internal note (private)'));
  const text = h('textarea', { placeholder: 'Write for the people who reported this. Be specific about what happens next.' });

  return h('div', {},
    header(`Case #${c.caseNo}`, h('button', { class: 'btn ghost sm', onclick: () => ctx.go('cases') }, 'All cases')),
    h('div', { class: 'section stack' },
      h('div', { class: 'row' }, statusTag(c.status), sevTag(c.severity), h('span', { class: 'tag' }, pretty(c.category)), h('span', { class: 'tag' }, `CONFIDENCE ${c.confidence}`), demoTag(c.isDemo),
        d.readOnly ? h('span', { class: 'tag warn' }, 'NOT ROUTED TO YOU · READ ONLY') : null),
      h('h1', {}, c.title),
      h('div', { class: 'muted' }, [c.place, `${c.independentReports} independent voices`, `opened ${ago(c.createdAt)}`].filter(Boolean).join(' · ')),
    ),
    d.readOnly
      ? h('div', { class: 'section small muted' }, 'This case is emerging in your field but has not been routed to any organisation. NEXA admins route cases; you can see it so nothing surprises you.')
      : h('div', { class: 'section grid g2' },
        h('div', { class: 'card stack' },
          h('h3', {}, 'Respond'), kind, text,
          h('button', { class: 'btn violet', onclick: (e) => act(e.currentTarget, () => post(`/verified/cases/${id}/updates`, { kind: kind.value, text: text.value }), 'Published').then((o) => o && reload()) }, 'Publish'),
          h('div', { class: 'small muted' }, 'Responses and actions notify everyone who reported this case.'),
        ),
        h('div', { class: 'card stack' },
          h('h3', {}, 'Move the case forward'),
          next.length ? [statusSel, statusMsg,
            h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, () => post(`/verified/cases/${id}/status`, { to: statusSel.value, message: statusMsg.value || undefined, expectedVersion: c.version }), 'Updated').then((o) => o && reload()) }, 'Update status')]
            : h('div', { class: 'muted' }, c.status === 'RESOLVED' ? 'Resolved. The community is now giving feedback; admins close or reopen.' : 'No change available from this state.'),
          h('div', { class: 'small muted' }, 'Reporting "resolved" opens community feedback. If most people disagree, the case is sent back for review.'),
        ),
      ),
    d.recommendations.length ? h('div', { class: 'section stack' }, h('h2', {}, 'From your AI agent'),
      d.recommendations.map((r) => recCard(r, (rid) => `/verified/recommendations/${rid}/decide`, reload, { canDecide: ['RESPONSE', 'ACTION', 'STATUS_CHANGE', 'NOTE'].includes(r.kind) }))) : null,
    h('div', { class: 'section stack' }, h('h2', {}, 'Timeline'), timeline(d.timeline)),
    h('div', { class: 'section stack' }, h('h2', {}, `What people reported (${d.reports.length})`),
      h('div', { class: 'small muted' }, 'Reporter identities are withheld from organisations by design.'),
      d.reports.map((r) => h('div', { class: 'card stack' },
        h('div', { class: 'row' }, h('strong', {}, r.title), sevTag(r.severity), h('span', { class: 'small muted', style: { marginLeft: 'auto' } }, ago(r.at))),
        r.excerpt ? h('div', {}, r.excerpt) : null,
        r.place ? h('div', { class: 'small muted' }, `📍 ${r.place}`) : null))),
  );
}

export const orgViews = {
  overview: {
    nav: 'Overview', icon: '◎',
    async render(ctx) {
      const d = await get('/verified/overview');
      const c = d.counts;
      return h('div', {},
        header(d.entity.name, h('span', { class: 'chip' }, `@${d.entity.handle}`), h('span', { class: 'tag violet' }, pretty(d.entity.industry).toUpperCase()), demoTag(d.entity.is_demo)),
        h('div', { class: 'section grid g4' },
          h('button', { class: 'card stack link-card', onclick: () => ctx.go('tags') }, h('div', { class: 'kpi-v' }, d.accountability.open_tags), h('div', { class: 'small' }, 'Tags waiting for a reply')),
          h('button', { class: 'card stack link-card', onclick: () => ctx.go('surveys') }, h('div', { class: 'kpi-v' }, d.accountability.open_surveys), h('div', { class: 'small' }, 'Open surveys')),
          h('button', { class: 'card stack link-card', onclick: () => ctx.go('briefs') }, h('div', { class: 'kpi-v' }, d.accountability.unread_briefs), h('div', { class: 'small' }, 'Unread Supreme briefs')),
          h('button', { class: 'card stack link-card', onclick: () => ctx.go('audit') }, h('div', { class: 'kpi-v' }, d.accountability.audit_open), h('div', { class: 'small' }, 'Open audit findings'))),
        h('div', { class: 'section grid g4' },
          stat('Awaiting acknowledgement', c.awaiting_ack),
          stat('In progress', c.active),
          stat('Reopened', c.reopened),
          stat('Resolved', c.resolved),
        ),
        d.pendingRecommendations ? h('div', { class: 'section' }, h('div', { class: 'card row between' },
          h('span', {}, `${d.pendingRecommendations} AI recommendation(s) waiting for your decision`),
          h('button', { class: 'btn violet sm', onclick: () => ctx.go('approvals') }, 'Review'))) : null,
        h('div', { class: 'section stack' }, h('h2', {}, 'How you are doing'), responsivenessBlock(d.responsiveness),
          d.responsiveness.unheard.length ? h('div', { class: 'card stack' }, h('h3', {}, 'Still waiting for your first response'),
            d.responsiveness.unheard.map((u) => h('div', { class: 'row between', style: { cursor: 'pointer' }, onclick: () => ctx.go('case', u.id) },
              h('span', {}, `#${u.case_no} ${u.title}`), h('span', { class: 'small muted' }, `${u.independent_reports} voices · ${ago(u.created_at)}`)))) : null),
        h('div', { class: 'section stack' }, h('h2', {}, `What people are saying about ${pretty(d.entity.industry).toLowerCase()} · 7 days`), pulseBlock(d.pulse)),
      );
    },
  },

  cases: {
    nav: 'Cases', icon: '▤',
    async render(ctx) {
      const list = h('div', { class: 'list' });
      let view = 'mine';
      const tabs = h('div', { class: 'tabs' });
      const load = async () => {
        clear(tabs).append(
          h('button', { class: view === 'mine' ? 'on' : '', onclick: () => { view = 'mine'; load(); } }, 'Routed to us'),
          h('button', { class: view === 'industry' ? 'on' : '', onclick: () => { view = 'industry'; load(); } }, 'Emerging in our field'),
        );
        const d = await get(`/verified/cases?view=${view}`);
        clear(list).append(...(d.items.length ? d.items.map((c) => caseRow(c, () => ctx.go('case', c.id)))
          : [h('div', { class: 'empty' }, view === 'mine' ? 'No cases routed to you yet.' : 'Nothing unrouted in your field.')]));
      };
      await load();
      return h('div', {}, header('Cases'), tabs, list);
    },
  },
  case: { parent: 'cases', render: orgCase },

  approvals: {
    nav: 'Approvals', icon: '✓', badge: 'pending_recommendations',
    async render(ctx) {
      const d = await get('/verified/recommendations');
      return h('div', {}, header('Your Industry AI suggests'),
        h('div', { class: 'section small muted' }, 'Your Industry AI drafts case responses, replies to tags and surveys; you decide. Approved posts go out under your account’s name, exactly as you edited them.'),
        h('div', { class: 'section stack' }, d.items.length
          ? d.items.map((r) => h('div', { class: 'stack' }, recCard(r, (id) => `/verified/recommendations/${id}/decide`, () => ctx.go('approvals')),
            r.caseId ? h('button', { class: 'btn ghost sm', style: { alignSelf: 'flex-start' }, onclick: () => ctx.go('case', r.caseId) }, 'Open case') : null))
          : h('div', { class: 'empty' }, 'Nothing waiting.')));
    },
  },

  tags: orgAccountViews.tags,
  surveys: orgAccountViews.surveys,
  reports: orgAccountViews.reports,
  briefs: orgAccountViews.briefs,
  audit: orgAccountViews.audit,
  agent: {
    nav: 'Industry AI', icon: '⌬',
    async render(ctx) {
      const [d, ov] = await Promise.all([get('/verified/agent-apps'), get('/verified/overview')]);
      const name = h('input', { placeholder: `${ctx.org.entity.name} agent` });
      const reload = () => ctx.go('agent');
      return h('div', {}, header('Your Industry AI'),
        h('div', { class: 'section stack' },
          h('p', { class: 'muted' }, 'Your Industry AI handles everything that concerns your account: cases matched to you, posts that tag you, posts in your field and area, surveys, and your progress reports to Supreme. It drafts; you approve (unless you turn on autopublish below). It never sees who reported anything.'),
          autopublishCard(ov.entity, reload),
          h('div', { class: 'card stack' }, h('h3', {}, 'New agent app'), name,
            h('button', { class: 'btn violet', onclick: async (e) => { const r = await act(e.currentTarget, () => post('/verified/agent-apps', { name: name.value })); if (r) showCredentials(r.credentials, reload); } }, 'Create'),
            h('div', { class: 'small muted' }, `Scopes: ${d.availableScopes.join(', ')}`)),
        ),
        h('div', { class: 'section stack' }, d.items.length ? d.items.map((a) => appCard(a, {
          rotate: () => post(`/verified/agent-apps/${a.id}/rotate`),
          update: (b) => patch(`/verified/agent-apps/${a.id}`, b),
          reload,
          deliveries: d.deliveries.filter((w) => w.app_id === a.id),
          retry: (wid) => post(`/verified/deliveries/${wid}/retry`),
        })) : h('div', { class: 'muted' }, 'No agent connected yet.')),
        h('div', { class: 'section stack' }, h('h3', {}, 'Quick start'),
          h('pre', { class: 'mono card' }, [
            `curl -X POST ${location.origin}/oauth/token \\`,
            '  -d grant_type=client_credentials -d client_id=$NEXA_CLIENT_ID -d client_secret=$NEXA_CLIENT_SECRET',
            '',
            `curl ${location.origin}/graph/v1/cases -H "Authorization: Bearer $TOKEN"`,
          ].join('\n'))),
      );
    },
  },
};
