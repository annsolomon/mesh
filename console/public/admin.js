// Admin + Supreme views.
import {
  h, clear, get, post, patch, del, act, toast, modal, pretty, pct, ago, when,
  statusTag, sevTag, demoTag, stat, pulseBlock, responsivenessBlock, timeline, voiceBars,
} from './lib.js';
import { commandViews } from './command.js';
import { adminAccountViews } from './accounts.js';
import { liveViews } from './live.js';
import { supremeViews } from './supreme.js';

const header = (title, ...right) => h('div', { class: 'head' }, h('h2', { class: 'grow' }, title), ...right);

const STATUSES = ['DETECTED', 'VERIFYING', 'ROUTED', 'ACKNOWLEDGED', 'IN_PROGRESS', 'BLOCKED', 'ACTION_TAKEN', 'MONITORING', 'RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED', 'REOPENED', 'CLOSED'];
const NEXT = {
  DETECTED: ['VERIFYING', 'ROUTED', 'CLOSED'], VERIFYING: ['ROUTED', 'CLOSED'], ROUTED: ['ACKNOWLEDGED', 'VERIFYING'],
  ACKNOWLEDGED: ['IN_PROGRESS', 'BLOCKED'], IN_PROGRESS: ['ACTION_TAKEN', 'BLOCKED'], BLOCKED: ['IN_PROGRESS'],
  ACTION_TAKEN: ['MONITORING', 'RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED'], MONITORING: ['RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED'],
  RESOLVED: ['CLOSED', 'REOPENED'], PARTIALLY_RESOLVED: ['IN_PROGRESS', 'REOPENED', 'CLOSED'], UNRESOLVED: ['REOPENED', 'CLOSED'],
  REOPENED: ['ROUTED', 'IN_PROGRESS'], CLOSED: ['REOPENED'],
};

export function caseRow(c, onClick) {
  return h('div', { class: 'item', onclick: onClick },
    h('div', { class: 'row' }, h('span', { class: 'muted small' }, `#${c.caseNo}`), statusTag(c.status), sevTag(c.severity), h('span', { class: 'tag' }, pretty(c.category)), demoTag(c.isDemo),
      c.pendingRecommendations ? h('span', { class: 'tag violet' }, `${c.pendingRecommendations} AI rec.`) : null,
      h('span', { class: 'small muted', style: { marginLeft: 'auto' } }, ago(c.updatedAt))),
    h('h3', { style: { margin: '4px 0 2px' } }, c.title),
    h('div', { class: 'small muted' }, [c.place, `${c.independentReports} voices`, `${pretty(c.confidence).toLowerCase()} confidence`, c.entity ? `→ ${c.entity.name}` : 'unassigned'].filter(Boolean).join(' · ')),
  );
}

export function recCard(r, decidePath, onDone, { canDecide = true } = {}) {
  const text = h('textarea', { value: r.payload?.text ?? '' });
  const note = h('input', { placeholder: 'Note for the record (optional)' });
  const decide = (decision) => (e) => act(e.currentTarget, () => post(decidePath(r.id), {
    decision, note: note.value || undefined, editedText: r.payload?.text !== undefined && text.value !== r.payload.text ? text.value : undefined,
  }), decision === 'APPROVE' ? 'Approved — the system carried it out' : 'Rejected').then((out) => out && onDone());
  return h('div', { class: 'card stack' },
    h('div', { class: 'row' },
      h('span', { class: 'tag violet' }, `${r.source}${r.app ? ` · ${r.app}` : ''}`), h('span', { class: 'tag' }, r.kind),
      h('span', { class: `tag ${r.risk === 'HIGH' || r.risk === 'CRITICAL' ? 'danger' : r.risk === 'MEDIUM' ? 'warn' : ''}` }, `RISK ${r.risk}`),
      h('span', { class: 'tag' }, `CONFIDENCE ${r.confidence}`), statusTag(r.status),
      h('span', { class: 'small muted', style: { marginLeft: 'auto' } }, ago(r.createdAt)),
    ),
    r.caseNo ? h('div', { class: 'small muted' }, `Case #${r.caseNo} · ${r.caseTitle}`) : null,
    r.kind === 'REPLY' && r.postExcerpt ? h('div', { class: 'reply-quote' }, h('div', { class: 'small muted' }, 'Replying to'), r.postExcerpt) : null,
    r.kind === 'SURVEY' ? h('div', { class: 'reply-quote stack' }, h('strong', {}, (r.payload?.survey ?? r.payload)?.title),
      ((r.payload?.survey ?? r.payload)?.questions ?? []).map((q) => h('div', { class: 'small' }, `• ${q.text}${q.options ? ` (${q.options.join(' / ')})` : q.type === 'RATING' ? ' (1–5)' : ''}`))) : null,
    h('h3', {}, r.summary),
    r.reason ? h('div', { class: 'muted' }, r.reason) : null,
    r.evidence?.length ? h('div', { class: 'small muted' }, `Evidence: ${r.evidence.map((e) => Object.entries(e).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' ')).join(' | ')}`) : null,
    r.kind === 'STATUS_CHANGE' ? h('div', {}, 'Proposed status: ', statusTag(r.payload?.to)) : null,
    r.kind === 'ROUTE' ? h('div', { class: 'small' }, `Proposed organisation: ${r.payload?.entityId}`) : null,
    r.status === 'PENDING' && canDecide ? [
      r.payload?.text !== undefined ? h('div', {}, h('label', {}, 'Text that will be published (you can edit it)'), text) : null,
      note,
      h('div', { class: 'row' },
        h('button', { class: 'btn violet', onclick: decide('APPROVE') }, 'Approve & execute'),
        h('button', { class: 'btn danger', onclick: decide('REJECT') }, 'Reject'),
      ),
    ] : r.decisionNote ? h('div', { class: 'small muted' }, `Decision note: ${r.decisionNote}`) : null,
  );
}

async function caseDetail(ctx, id) {
  const d = await get(`/admin/cases/${id}`);
  const c = d.case;
  const reload = () => ctx.go('case', id);
  const entitySel = h('select', {}, d.routeCandidates.map((e) => h('option', { value: e.id }, `${e.name} · ${pretty(e.industry)}`)));
  const routeNote = h('input', { placeholder: 'Routing note (optional)' });
  const statusSel = h('select', {}, (NEXT[c.status] ?? []).map((s) => h('option', { value: s }, pretty(s))));
  const statusMsg = h('input', { placeholder: 'Public message for the timeline (optional)' });
  const updKind = h('select', {}, h('option', { value: 'RESPONSE' }, 'Official response'), h('option', { value: 'ACTION' }, 'Action taken'));
  const updText = h('textarea', { placeholder: 'Shown publicly on the case timeline and sent to reporters' });

  return h('div', {},
    header(`Case #${c.caseNo}`, h('button', { class: 'btn ghost sm', onclick: () => ctx.go('cases') }, 'All cases')),
    h('div', { class: 'section stack' },
      h('div', { class: 'row' }, statusTag(c.status), sevTag(c.severity), h('span', { class: 'tag' }, pretty(c.category)), h('span', { class: 'tag' }, `CONFIDENCE ${c.confidence}`), demoTag(c.isDemo)),
      h('h1', {}, c.title),
      h('div', { class: 'muted' }, [c.place, `${c.independentReports} independent voices`, c.entity ? `Routed to ${c.entity.name}` : 'Not routed', `v${c.version}`].filter(Boolean).join(' · ')),
    ),
    h('div', { class: 'section grid g2' },
      h('div', { class: 'card stack' },
        h('h3', {}, 'Route to a verified organisation'),
        d.routeCandidates.length ? [entitySel, routeNote,
          h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, () => post(`/admin/cases/${id}/route`, { entityId: entitySel.value, note: routeNote.value || undefined }), 'Routed').then((o) => o && reload()) }, 'Route case')]
          : h('div', { class: 'muted' }, 'No verified organisations yet.'),
      ),
      h('div', { class: 'card stack' },
        h('h3', {}, 'Change status'),
        (NEXT[c.status] ?? []).length ? [statusSel, statusMsg,
          h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, () => post(`/admin/cases/${id}/status`, { to: statusSel.value, message: statusMsg.value || undefined, expectedVersion: c.version }), 'Status updated').then((o) => o && reload()) }, 'Update status')]
          : h('div', { class: 'muted' }, 'No transitions available.'),
        h('div', { class: 'small muted' }, 'Uses optimistic locking: if someone changed the case meanwhile you will be asked to reload.'),
      ),
    ),
    c.entity ? h('div', { class: 'section stack' },
      h('h3', {}, 'Post an official update (as admin)'), updKind, updText,
      h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, () => post(`/admin/cases/${id}/updates`, { kind: updKind.value, text: updText.value }), 'Published').then((o) => o && reload()) }, 'Publish update'),
    ) : null,
    d.recommendations.length ? h('div', { class: 'section stack' }, h('h2', {}, 'AI recommendations'),
      d.recommendations.map((r) => recCard({ ...r, caseNo: null }, (rid) => `/admin/recommendations/${rid}/decide`, reload))) : null,
    h('div', { class: 'section stack' }, h('h2', {}, 'Timeline'), timeline(d.timeline)),
    h('div', { class: 'section stack' }, h('h2', {}, `Reports (${d.reports.length})`),
      h('div', { class: 'small muted' }, 'Reporter handles are visible to admins only — never to organisations, agents or the public.'),
      h('table', {}, h('thead', {}, h('tr', {}, ['When', 'Reporter', 'Report', 'Severity', 'Place'].map((t) => h('th', {}, t)))),
        h('tbody', {}, d.reports.map((r) => h('tr', {},
          h('td', {}, ago(r.at)), h('td', {}, r.reporter), h('td', {}, h('strong', {}, r.title), r.excerpt ? h('div', { class: 'muted' }, r.excerpt) : null),
          h('td', {}, sevTag(r.severity)), h('td', {}, r.place)))))),
  );
}

const baseViews = {
  overview: {
    nav: 'Overview', icon: '◎',
    async render(ctx) {
      const d = await get('/admin/overview?window=24h');
      const c = d.counts;
      return h('div', {},
        header('System overview', h('span', { class: 'small muted' }, `as of ${new Date().toLocaleTimeString()}`)),
        h('div', { class: 'section grid g4' },
          stat('Users', c.users, `${c.verified_users} verified`),
          stat('Posts · 24h', c.posts_24h, `${c.mesh_posts_24h} via mesh`),
          stat('Signals · 24h', c.signals_24h),
          stat('Open cases', c.cases_open, `${c.cases_unrouted} not routed`),
          stat('AI recs to review', c.pending_recommendations),
          stat('Orgs to review', c.pending_entities, `${c.verified_entities} verified`),
          stat('Active phones · 24h', c.active_devices),
          stat('AI apps', c.agents_active, c.webhooks_dead ? `${c.webhooks_dead} failed webhooks` : 'webhooks healthy'),
        ),
        h('div', { class: 'section stack' }, h('h2', {}, 'Opinion pulse · 24h'), pulseBlock(d.pulse)),
        h('div', { class: 'section stack' }, h('h2', {}, 'Is the system listening?'), responsivenessBlock(d.responsiveness),
          d.responsiveness.unheard.length ? h('div', { class: 'card stack' }, h('h3', {}, 'Unheard — no official response yet'),
            d.responsiveness.unheard.map((u) => h('div', { class: 'row between', style: { cursor: 'pointer' }, onclick: () => ctx.go('case', u.id) },
              h('span', {}, `#${u.case_no} ${u.title}`), h('span', { class: 'row' }, h('span', { class: 'small muted' }, `${u.independent_reports} voices · ${ago(u.created_at)}`), sevTag(u.severity))))) : null),
        h('div', { class: 'section stack' }, h('h2', {}, 'Services'), healthTable(d.system)),
      );
    },
  },

  supreme: {
    nav: 'Ask Supreme', icon: '✦',
    async render(ctx) {
      const q = h('textarea', { placeholder: 'e.g. What is unresolved and unheard? · What peaked today? · Summarise case #3 · Which cases were reopened?' });
      const out = h('div', { class: 'stack' });
      const ask = async (btn) => {
        const r = await act(btn, () => post('/admin/supreme/query', { question: q.value }));
        if (!r) return;
        clear(out).append(h('div', { class: 'card stack' },
          h('div', { class: 'row' },
            h('span', { class: 'tag violet' }, r.engine), h('span', { class: 'tag' }, `CONFIDENCE ${r.confidence}`),
            r.fallbackFrom ? h('span', { class: 'tag warn' }, `${r.fallbackFrom} unavailable — built-in engine answered`) : null),
          h('div', { class: 'answer' }, r.answer),
          r.sources.length ? h('div', { class: 'stack' }, h('div', { class: 'small muted' }, 'Sources'),
            h('div', { class: 'row' }, r.sources.map((s) => h('span', {
              class: 'tag', style: { cursor: s.type === 'case' ? 'pointer' : 'default' },
              onclick: s.type === 'case' ? () => ctx.go('case', s.id) : null,
            }, `${s.type}: ${s.label}`)))) : h('div', { class: 'small muted' }, 'No sources — treat as unverified.'),
        ));
      };
      const btn = h('button', { class: 'btn violet', onclick: (e) => ask(e.currentTarget) }, 'Ask');
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) ask(btn); });
      const apps = await get('/admin/supreme-apps');
      const external = apps.items.find((a) => a.status === 'ACTIVE' && a.queryUrl);
      return h('div', {},
        header('Supreme'),
        h('div', { class: 'section stack' },
          h('p', { class: 'muted' }, 'System-wide intelligence for the admin team. Answers are grounded in NEXA data and always list their sources. Supreme can recommend; it cannot act.'),
          h('div', { class: 'card small' }, external
            ? `Connected external Supreme AI: ${external.name} (${external.queryUrl}). Questions go there first; the built-in grounded engine answers if it is unreachable.`
            : 'No external Supreme AI connected — the built-in grounded engine answers. Connect yours under AI apps.'),
          q, h('div', { class: 'row' }, btn, h('span', { class: 'small muted' }, 'Ctrl/⌘ + Enter')),
          out,
        ),
      );
    },
  },

  cases: {
    nav: 'Cases', icon: '▤', badge: 'cases_unrouted',
    async render(ctx) {
      const list = h('div', { class: 'list' });
      const status = h('select', {}, h('option', { value: '' }, 'Any status'), STATUSES.map((s) => h('option', { value: s }, pretty(s))));
      const load = async () => {
        const d = await get(`/admin/cases${status.value ? `?status=${status.value}` : ''}`);
        clear(list).append(...(d.items.length ? d.items.map((c) => caseRow(c, () => ctx.go('case', c.id))) : [h('div', { class: 'empty' }, 'No cases')]));
      };
      status.onchange = load;
      await load();
      return h('div', {}, header('Cases', h('div', { style: { width: '200px' } }, status)), list);
    },
  },
  case: { parent: 'cases', render: caseDetail },

  recommendations: {
    nav: 'Approvals', icon: '✓', badge: 'pending_recommendations',
    async render(ctx) {
      const d = await get('/admin/recommendations');
      const done = () => ctx.go('recommendations');
      return h('div', {},
        header('AI recommendations awaiting a human'),
        h('div', { class: 'section small muted' }, 'Nothing here has happened yet. Approving executes it exactly once and records who decided.'),
        h('div', { class: 'section stack' }, d.items.length
          ? d.items.map((r) => h('div', { class: 'stack' }, recCard(r, (id) => `/admin/recommendations/${id}/decide`, done),
            h('button', { class: 'btn ghost sm', style: { alignSelf: 'flex-start' }, onclick: () => ctx.go('case', r.caseId) }, 'Open case')))
          : h('div', { class: 'empty' }, 'Queue is empty.')),
      );
    },
  },

  organisations: {
    nav: 'Organisations', icon: '◈', badge: 'pending_entities',
    async render(ctx) {
      const d = await get('/admin/entities');
      const review = (e, decision) => async (ev) => {
        const note = decision === 'VERIFY' || decision === 'REINSTATE' ? '' : (window.prompt(`Reason to ${decision.toLowerCase()} ${e.name}?`) ?? null);
        if (note === null) return;
        const ok = await act(ev.currentTarget, () => post(`/admin/entities/${e.id}/review`, { decision, note }), `${pretty(decision)} done`);
        if (ok) ctx.go('organisations');
      };
      const order = { PENDING: 0, VERIFIED: 1, SUSPENDED: 2, REJECTED: 3 };
      return h('div', {},
        header('Organisations'),
        h('div', { class: 'list' }, d.items.sort((a, b) => order[a.status] - order[b.status]).map((e) => h('div', { class: 'item static stack' },
          h('div', { class: 'row' }, h('h3', {}, e.name), statusTag(e.status), h('span', { class: 'tag' }, pretty(e.industry)), demoTag(e.is_demo),
            h('span', { class: 'small muted', style: { marginLeft: 'auto' } }, `applied ${ago(e.created_at)}`)),
          h('div', { class: 'muted' }, e.description || 'No description'),
          h('div', { class: 'small muted' }, `Owner @${e.owner_handle} (${e.owner_email}) · area: ${e.service_area || '—'} · ${e.website || 'no website'} · ${e.cases} cases`),
          e.review_note ? h('div', { class: 'small' }, `Note: ${e.review_note}`) : null,
          h('div', { class: 'row' },
            e.status === 'PENDING' || e.status === 'REJECTED' ? h('button', { class: 'btn violet sm', onclick: review(e, 'VERIFY') }, 'Verify') : null,
            e.status === 'PENDING' ? h('button', { class: 'btn danger sm', onclick: review(e, 'REJECT') }, 'Reject') : null,
            e.status === 'VERIFIED' ? h('button', { class: 'btn danger sm', onclick: review(e, 'SUSPEND') }, 'Suspend') : null,
            e.status === 'SUSPENDED' ? h('button', { class: 'btn sm', onclick: review(e, 'REINSTATE') }, 'Reinstate') : null,
          ),
        ))),
      );
    },
  },

  users: {
    nav: 'People', icon: '☺',
    async render() {
      const q = h('input', { placeholder: 'Search handle, name or email' });
      const body = h('tbody');
      const load = async () => {
        const d = await get(`/admin/users?q=${encodeURIComponent(q.value)}`);
        clear(body).append(...d.items.map((u) => h('tr', {},
          h('td', {}, h('strong', {}, u.name), h('div', { class: 'muted' }, `@${u.handle}`), demoTag(u.isDemo)),
          h('td', {}, u.email), h('td', {}, h('span', { class: 'tag' }, u.role), u.entityName ? h('div', { class: 'small muted' }, u.entityName) : null),
          h('td', {}, u.posts), h('td', {}, u.suspended ? h('span', { class: 'tag danger' }, 'SUSPENDED') : h('span', { class: 'tag ok' }, 'ACTIVE')),
          h('td', {}, u.role === 'ADMIN' ? null : h('button', {
            class: u.suspended ? 'btn sm' : 'btn danger sm',
            onclick: (e) => act(e.currentTarget, () => patch(`/admin/users/${u.id}`, { suspended: !u.suspended }), u.suspended ? 'Reinstated' : 'Suspended — all sessions revoked').then((o) => o && load()),
          }, u.suspended ? 'Reinstate' : 'Suspend')),
        )));
      };
      let t;
      q.oninput = () => { clearTimeout(t); t = setTimeout(load, 250); };
      await load();
      return h('div', {}, header('People', h('div', { style: { width: '280px' } }, q)),
        h('div', { class: 'section' }, h('table', {}, h('thead', {}, h('tr', {}, ['Person', 'Email', 'Role', 'Posts', 'State', ''].map((x) => h('th', {}, x)))), body)));
    },
  },

  moderation: {
    nav: 'Moderation', icon: '⚑',
    async render(ctx) {
      const d = await get('/admin/posts');
      return h('div', {}, header('Recent public posts'),
        h('div', { class: 'list' }, d.items.map((p) => h('div', { class: 'item static stack' },
          h('div', { class: 'row' }, h('strong', {}, p.author.name), h('span', { class: 'muted' }, `@${p.author.handle}`),
            p.viaMesh ? h('span', { class: 'tag violet' }, `MESH · ${p.hopCount} HOPS`) : null, h('span', { class: 'tag' }, p.signature),
            h('span', { class: 'tag' }, pretty(p.lens.topic)), p.lens.signalSuggested ? sevTag(p.lens.severity) : null, demoTag(p.isDemo),
            h('span', { class: 'small muted', style: { marginLeft: 'auto' } }, ago(p.createdAt))),
          h('div', {}, p.content),
          h('div', { class: 'row' }, h('button', {
            class: 'btn danger sm',
            onclick: async (e) => {
              const reason = window.prompt('Why is this post being removed? (recorded in the audit log)');
              if (!reason) return;
              const ok = await act(e.currentTarget, () => del(`/admin/posts/${p.id}`, { reason }), 'Removed');
              if (ok) ctx.go('moderation');
            },
          }, 'Remove')),
        ))));
    },
  },

  industries: {
    nav: 'Industries', icon: '▦',
    async render(ctx, arg) {
      const [industry = 'ALL', win = '7d'] = arg ? String(arg).split(':') : [];
      const d = await get(`/admin/intelligence?industry=${industry}&window=${win}`);
      const pickInd = h('select', { onchange: (e) => ctx.go('industries', `${e.target.value}:${win}`) },
        h('option', { value: 'ALL' }, 'All industries'), INDUSTRY_LIST.map((i) => h('option', { value: i }, pretty(i))));
      pickInd.value = industry;
      const pickWin = h('select', { onchange: (e) => ctx.go('industries', `${industry}:${e.target.value}`) },
        ['24h', '7d', '30d'].map((w) => h('option', { value: w }, w)));
      pickWin.value = win;
      return h('div', {},
        header(industry === 'ALL' ? 'Industry intelligence' : `${pretty(industry)} intelligence`, pickInd, pickWin),
        h('p', { class: 'muted' }, 'The same algorithms the Industry (level 2) and Supreme (level 1) AI read. Arithmetic, not a model — every number traces back to cases, signals and posts.'),
        industry === 'ALL' ? systemIntel(d, ctx, win) : industryIntel(d, ctx),
        h('div', { class: 'section card stack' }, h('h3', {}, 'How each number is made'),
          Object.entries(d.methods).map(([k, v]) => h('div', { class: 'small' }, h('strong', {}, `${pretty(k.replace(/([A-Z])/g, '_$1'))}: `), h('span', { class: 'muted' }, v)))),
      );
    },
  },

  ai: {
    nav: 'AI apps', icon: '⌬',
    async render(ctx) {
      const d = await get('/admin/supreme-apps');
      const sweeps = await Promise.all(d.items.filter((a) => a.status !== 'REVOKED').map(async (a) => [a.id, await get(`/admin/supreme-apps/${a.id}/sweep`).catch(() => null)]));
      const sweepOf = Object.fromEntries(sweeps);

      const name = h('input', { placeholder: 'e.g. Supreme Layer (your AI)' });
      const create = h('button', {
        class: 'btn violet',
        onclick: async (e) => {
          const r = await act(e.currentTarget, () => post('/admin/supreme-apps', { name: name.value }));
          if (r) showCredentials(r.credentials, () => ctx.go('ai'));
        },
      }, 'Create Supreme app');

      const iName = h('input', { placeholder: 'e.g. Infrastructure Industry AI' });
      const iInd = h('select', {}, d.industries.map((i) => h('option', { value: i }, pretty(i))));
      const iCreate = h('button', {
        class: 'btn violet',
        onclick: async (e) => {
          const r = await act(e.currentTarget, () => post('/admin/industry-apps', { name: iName.value, industry: iInd.value }));
          if (r) showCredentials(r.credentials, () => ctx.go('ai'));
        },
      }, 'Create Industry app');

      const level = (k) => h('div', { class: 'small muted' }, h('strong', {}, `Level ${d.levels[k].level} · ${d.levels[k].label}. `), `Sees: ${d.levels[k].sees} `, `Algorithms: ${d.levels[k].algorithms}`);
      const covered = new Set(d.industryApps.filter((a) => a.status === 'ACTIVE').map((a) => a.industry));

      return h('div', {}, header('Agent Connect'),
        h('div', { class: 'section stack' },
          h('p', { class: 'muted' }, 'External AI plugs in like an Instagram Graph API app: client credentials → short-lived token → scoped /graph/v1 endpoints → signed webhooks. Three levels, each narrower than the one above. Every level recommends; a person approves. See agents/README.md.'),
          h('div', { class: 'grid g2' },
            h('div', { class: 'card stack' }, h('h3', {}, 'New Supreme app'), level('SUPREME'), name, create,
              h('div', { class: 'small muted' }, `Scopes: ${d.availableScopes.join(', ')}`)),
            h('div', { class: 'card stack' }, h('h3', {}, 'New Industry app'), level('INDUSTRY'), iName, iInd, iCreate,
              h('div', { class: 'small muted' }, `Scopes: ${d.industryScopes.join(', ')}`)),
          ),
        ),
        h('div', { class: 'section stack' }, h('h2', {}, 'Level 1 · Supreme'),
          d.items.length ? d.items.map((a) => h('div', { class: 'stack' },
            sweepOf[a.id] ? sweepCard(sweepOf[a.id]) : null,
            appCard(a, {
              rotate: () => post(`/admin/supreme-apps/${a.id}/rotate`),
              update: (b) => patch(`/admin/supreme-apps/${a.id}`, b),
              reload: () => ctx.go('ai'),
              supreme: true,
            }))) : h('div', { class: 'muted' }, 'None yet.')),
        h('div', { class: 'section stack' }, h('h2', {}, 'Level 2 · Industry'),
          h('div', { class: 'row' }, d.industries.map((i) => h('span', { class: `tag ${covered.has(i) ? 'ok' : ''}` }, `${pretty(i)} ${covered.has(i) ? '· AI' : '· none'}`))),
          d.industryApps.length ? d.industryApps.map((a) => h('div', { class: 'stack' },
            h('div', { class: 'row' }, h('span', { class: 'tag violet' }, pretty(a.industry)),
              h('button', { class: 'btn ghost sm', onclick: () => ctx.go('industries', `${a.industry}:7d`) }, 'See what it sees')),
            appCard(a, {
              rotate: () => post(`/admin/industry-apps/${a.id}/rotate`),
              update: (b) => patch(`/admin/industry-apps/${a.id}`, b),
              reload: () => ctx.go('ai'),
            }))) : h('div', { class: 'muted' }, 'No industry has an AI yet. Supreme covers routing for industries without one.')),
        h('div', { class: 'section stack' }, h('h2', {}, 'Level 3 · Organisation agents'),
          d.agents.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Agent', 'Organisation', 'Industry', 'State', 'Webhook', 'Last seen'].map((x) => h('th', {}, x)))),
            h('tbody', {}, d.agents.map((a) => h('tr', {}, h('td', {}, a.name, h('div', { class: 'mono muted' }, a.clientId)), h('td', {}, a.entityName), h('td', {}, pretty(a.industry)),
              h('td', {}, statusTag(a.status)), h('td', { class: 'mono' }, a.webhookUrl ?? '—'), h('td', {}, ago(a.lastSeenAt)))))) : h('div', { class: 'muted' }, 'No organisation has connected an agent yet.')),
      );
    },
  },

  webhooks: {
    nav: 'Webhooks', icon: '↯', badge: 'webhooks_dead',
    async render(ctx) {
      const d = await get('/admin/webhooks');
      return h('div', {}, header('Webhook deliveries'),
        h('div', { class: 'section' }, h('table', {}, h('thead', {}, h('tr', {}, ['#', 'App', 'Event', 'State', 'Attempts', 'Last error', 'When', ''].map((x) => h('th', {}, x)))),
          h('tbody', {}, d.items.map((w) => h('tr', {},
            h('td', {}, w.id), h('td', {}, w.app_name, ' ', h('span', { class: 'tag' }, w.kind)), h('td', {}, w.event), h('td', {}, statusTag(w.status)),
            h('td', {}, w.attempts), h('td', { class: 'small muted' }, w.last_error ?? ''), h('td', {}, ago(w.created_at)),
            h('td', {}, w.status === 'DEAD' ? h('button', { class: 'btn sm', onclick: (e) => act(e.currentTarget, () => post(`/admin/webhooks/${w.id}/retry`), 'Queued for retry').then((o) => o && ctx.go('webhooks')) }, 'Retry') : null),
          ))))));
    },
  },

  audit: {
    nav: 'Audit log', icon: '⎙',
    async render() {
      const body = h('tbody');
      let before = null;
      const more = h('button', { class: 'btn ghost sm' }, 'Load older');
      const load = async () => {
        const d = await get(`/admin/audit${before ? `?before=${before}` : ''}`);
        body.append(...d.items.map((a) => h('tr', {},
          h('td', {}, when(a.created_at)), h('td', {}, h('span', { class: 'tag' }, a.actor_type), ' ', a.handle ? `@${a.handle}` : (a.actor_id ?? '')),
          h('td', {}, h('strong', {}, a.action)), h('td', { class: 'mono' }, a.target ?? ''), h('td', { class: 'mono muted' }, JSON.stringify(a.meta)),
        )));
        before = d.nextBefore;
        more.style.display = before ? '' : 'none';
      };
      more.onclick = (e) => act(e.currentTarget, load);
      await load();
      return h('div', {}, header('Audit log', h('span', { class: 'tag ok' }, 'APPEND-ONLY')),
        h('div', { class: 'section stack' }, h('table', {}, h('thead', {}, h('tr', {}, ['When', 'Actor', 'Action', 'Target', 'Details'].map((x) => h('th', {}, x)))), body), more));
    },
  },

  health: {
    nav: 'System health', icon: '♥',
    async render() {
      const d = await get('/admin/health');
      return h('div', {}, header('System health'), h('div', { class: 'section' }, healthTable(d)));
    },
  },
};

const INDUSTRY_LIST = ['INFRASTRUCTURE', 'TRANSPORT', 'TOURISM', 'ENVIRONMENT', 'SAFETY', 'EDUCATION', 'COMMERCE', 'HEALTH', 'GOVERNANCE'];
const TREND_TONE = { emerging: 'danger', growing: 'warn', stable: '', declining: 'ok', low_volume: '', no_activity: '' };
const trendTag = (t) => h('span', { class: `tag ${TREND_TONE[t] ?? ''}` }, pretty(t).toUpperCase());
const gapTag = (g) => h('span', { class: `tag ${g.gapScore >= 0.75 ? 'danger' : g.gapScore >= 0.4 ? 'warn' : 'ok'}` }, `GAP ${g.gapScore} · ${g.label.toUpperCase()}`);
const caseLink = (ctx, c) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); ctx.go('case', c.id); } }, `#${c.caseNo} ${c.title}`);
const countBars = (series, bucketHours) => voiceBars(series.map((v, i) => ({ voices: v, peak: false, bucket: new Date(Date.now() - (series.length - 1 - i) * bucketHours * 3600e3).toISOString() })));
const table = (heads, rows) => h('table', {}, h('thead', {}, h('tr', {}, heads.map((x) => h('th', {}, x)))), h('tbody', {}, rows));
const block = (title, body, empty) => h('div', { class: 'card stack' }, h('h3', {}, title), body && (!Array.isArray(body) || body.length) ? body : h('div', { class: 'muted small' }, empty));

function systemIntel(d, ctx, win) {
  return h('div', { class: 'stack' },
    h('div', { class: 'section grid g4' },
      stat('Voices', d.totals.voices, `${d.totals.reporters} reporters`),
      stat('Open cases', d.totals.openCases, `${d.totals.unrouted} not routed`),
      stat('Undersupplied industries', d.industries.filter((i) => i.demandSupply.gapScore >= 0.4).length),
      stat('Cross-industry hotspots', d.crossIndustry.length),
    ),
    h('div', { class: 'section' }, table(['Industry', 'Trend', 'Share of voice', 'Open / unrouted', 'People affected', 'Organisations', 'Demand vs supply', 'Recurring places'],
      d.industries.map((i) => h('tr', { style: { cursor: 'pointer' }, onclick: () => ctx.go('industries', `${i.industry}:${win}`) },
        h('td', {}, h('strong', {}, pretty(i.industry))), h('td', {}, trendTag(i.trend)), h('td', {}, pct(i.shareOfVoice)),
        h('td', {}, `${i.openCases} / ${i.unrouted}`), h('td', {}, i.demandSupply.affected), h('td', {}, i.demandSupply.organisations),
        h('td', {}, gapTag(i.demandSupply)), h('td', {}, i.recurringPlaces))))),
    h('div', { class: 'section' }, block('Cross-industry hotspots — co-occurrence, not a cause',
      d.crossIndustry.map((x) => h('div', { class: 'row between' }, h('strong', {}, x.place),
        h('span', { class: 'row' }, Object.entries(x.industries).map(([k, n]) => h('span', { class: 'tag' }, `${pretty(k)} ×${n}`))))),
      'No place has cases from more than one industry.')),
  );
}

function industryIntel(d, ctx) {
  const a = d.algorithms;
  const ds = a.demandSupply;
  const me = d.general.thisIndustry;
  return h('div', { class: 'stack' },
    h('div', { class: 'section grid g4' },
      stat('Trend', pretty(a.velocity.trend), `reports ${pretty(a.velocity.reportTrend).toLowerCase()} · talk ${pretty(a.velocity.conversationTrend).toLowerCase()}`),
      stat('Demand vs supply', ds.gapScore, `${ds.label} · ${ds.remainingCapacity}/${ds.totalCapacity} capacity free`),
      stat('Open cases', ds.openCases, `${ds.affected} people · ${ds.unrouted} not routed · ${ds.severe} severe`),
      stat('Rank by voice', `#${me.rank} of ${d.general.industries.length}`, `${pct(me.shareOfVoice)} of all voices`),
    ),
    h('div', { class: 'section grid g2' },
      block(`Reporters per ${a.velocity.bucketHours}h`, [countBars(a.velocity.reporters, a.velocity.bucketHours), h('div', { class: 'small muted' }, a.velocity.reporters.join(' · '))]),
      block(`Voices per ${a.velocity.bucketHours}h`, [countBars(a.velocity.voices, a.velocity.bucketHours), h('div', { class: 'small muted' }, a.velocity.voices.join(' · '))]),
    ),
    h('div', { class: 'section' }, block('Waiting for routing — best-matched organisations',
      a.routing.length ? table(['Case', 'Severity', 'Voices', 'Suggested'], a.routing.map((r) => h('tr', {},
        h('td', {}, caseLink(ctx, r.case), h('div', { class: 'small muted' }, r.case.place)), h('td', {}, sevTag(r.case.severity)), h('td', {}, r.case.independentReports),
        h('td', {}, r.candidates.length ? r.candidates.map((c, i) => h('div', { class: 'small' }, h('strong', {}, `${i + 1}. ${c.name}`), h('span', { class: 'muted' }, ` — ${c.why.join('; ')}`))) : h('span', { class: 'tag danger' }, 'NO ORGANISATION WITH CAPACITY'))))) : null,
      'Every open case in this industry is routed.')),
    h('div', { class: 'section grid g2' },
      block('Recurring places', a.recurring.map((r) => h('div', { class: 'stack', style: { gap: '4px' } },
        h('div', { class: 'row between' }, h('strong', {}, r.place), h('span', { class: 'row' }, h('span', { class: 'tag warn' }, `${r.cases} CASES / ${r.windowDays}D`), r.reopened ? h('span', { class: 'tag danger' }, `${r.reopened} REOPENED`) : null)),
        h('div', { class: 'small' }, r.items.map((i) => h('div', {}, caseLink(ctx, i), ' ', statusTag(i.status)))))), 'No place has repeated cases.'),
      block('Possibly the same problem', a.similarCases.map((p) => h('div', { class: 'stack', style: { gap: '2px' } },
        h('div', { class: 'row' }, h('span', { class: 'tag violet' }, `SIMILARITY ${p.similarity}`), p.distanceKm != null ? h('span', { class: 'tag' }, `${p.distanceKm} KM APART`) : null),
        h('div', { class: 'small' }, caseLink(ctx, p.a), ' ↔ ', caseLink(ctx, p.b)))), 'No open cases look alike.'),
    ),
    h('div', { class: 'section grid g2' },
      block('Hot places', a.hotPlaces.length ? table(['Place', 'Voices', 'Open cases'], a.hotPlaces.map((x) => h('tr', {}, h('td', {}, x.place), h('td', {}, x.voices), h('td', {}, x.open_cases)))) : null, 'No place activity in this window.'),
      block('Rising places', a.velocity.risingPlaces.map((x) => h('div', { class: 'row between' }, h('span', {}, x.place), h('span', { class: 'row' }, h('span', { class: 'small muted' }, x.series.join(' · ')), trendTag(x.trend)))), 'Nothing rising.'),
    ),
    h('div', { class: 'section' }, block('Shared places with other industries — co-occurrence, not a cause',
      a.crossIndustry.map((x) => h('div', { class: 'row between' }, h('strong', {}, x.place),
        h('span', { class: 'row' }, Object.entries(x.otherIndustries).map(([k, n]) => h('span', { class: 'tag' }, `${pretty(k)} ×${n}`))))),
      'This industry shares no place with another.')),
    h('div', { class: 'section' }, block('Organisations in this industry — context, not a ranking',
      a.organisations.length ? table(['Organisation', 'Service area', 'Open', 'Load', 'Responded', 'Resolved', 'Median hours to respond'], a.organisations.map((o) => h('tr', {},
        h('td', {}, o.name, demoTag(o.isDemo)), h('td', {}, o.serviceArea || '—'), h('td', {}, o.openCases), h('td', {}, pct(o.load)),
        h('td', {}, pct(o.responseRate)), h('td', {}, pct(o.resolutionRate)), h('td', {}, o.medianHoursToRespond ?? '—')))) : null,
      'No verified organisation in this industry — every case here is unserved supply.')),
    h('div', { class: 'section' }, block('Every industry (aggregates only)', table(['Industry', 'Trend', 'Voices', 'Reporters', 'Open', 'Momentum'],
      d.general.industries.map((i) => h('tr', { style: i.industry === d.industry ? { fontWeight: '700' } : {} },
        h('td', {}, pretty(i.industry)), h('td', {}, trendTag(i.trend)), h('td', {}, i.voices), h('td', {}, i.reporters), h('td', {}, i.openCases),
        h('td', {}, `${i.momentum > 0 ? '▲' : i.momentum < 0 ? '▼' : '·'} ${pct(Math.abs(i.momentum))}`)))))),
  );
}

function sweepCard(m) {
  return h('div', { class: 'card stack' },
    h('div', { class: 'row' }, h('h3', {}, 'Sweep coverage'),
      h('span', { class: `tag ${m.everyResourceSwept ? 'ok' : 'warn'}` }, m.everyResourceSwept ? 'EVERY RESOURCE SWEPT' : 'SWEEP INCOMPLETE'),
      h('span', { class: 'tag' }, `COVERAGE ${pct(m.coverage)}`)),
    table(['Resource', 'Rows now', 'Read in latest pass', 'Passes', 'Last complete'], m.resources.map((r) => h('tr', { title: r.about },
      h('td', {}, pretty(r.resource)), h('td', {}, r.total), h('td', {}, `${r.currentPass.read}${r.currentPass.inProgress ? ' …' : ''}`),
      h('td', {}, r.completedPasses), h('td', {}, ago(r.lastCompletedAt))))),
    h('div', { class: 'small muted' }, `Never readable by any AI: ${m.excluded.tables.map((t) => `${t.table} (${t.rows})`).join(', ')}; fields ${m.excluded.fields.join(', ')}.`),
  );
}

function healthTable(sys) {
  if (!sys) return null;
  const rows = Object.entries(sys.services ?? sys).filter(([, v]) => v && typeof v === 'object');
  if (!rows.length) return h('pre', { class: 'mono' }, JSON.stringify(sys, null, 2));
  return h('table', {}, h('tbody', {}, rows.map(([k, v]) => h('tr', {},
    h('td', {}, h('strong', {}, pretty(k))),
    h('td', {}, h('span', { class: `dot ${v.status === 'HEALTHY' ? 'ok' : v.status === 'DEGRADED' ? 'warn' : 'danger'}` }), ' ', v.status ?? ''),
    h('td', { class: 'small muted' }, Object.entries(v).filter(([kk]) => kk !== 'status').map(([kk, vv]) => `${kk}: ${typeof vv === 'object' ? JSON.stringify(vv) : vv}`).join(' · ')),
  ))));
}

export function showCredentials(c, onClose) {
  modal('Save these credentials now', h('div', { class: 'stack' },
    h('p', { class: 'muted' }, 'The client secret is shown exactly once. Only a hash is stored.'),
    h('div', { class: 'secret stack' },
      c.clientId ? [h('label', {}, 'client_id'), h('div', { class: 'mono' }, c.clientId)] : null,
      c.clientSecret ? [h('label', {}, 'client_secret'), h('div', { class: 'mono' }, c.clientSecret)] : null,
      c.webhookSecret ? [h('label', {}, 'webhook signing secret (HMAC-SHA256, header x-nexa-signature-256)'), h('div', { class: 'mono' }, c.webhookSecret)] : null,
    ),
    h('button', {
      class: 'btn ghost sm', style: { alignSelf: 'flex-start' },
      onclick: () => navigator.clipboard?.writeText(`NEXA_CLIENT_ID=${c.clientId ?? ''}\nNEXA_CLIENT_SECRET=${c.clientSecret ?? ''}\nNEXA_WEBHOOK_SECRET=${c.webhookSecret ?? ''}\n`).then(() => toast('Copied as .env lines')),
    }, 'Copy as .env'),
  ), [(close) => h('button', { class: 'btn', onclick: () => { close(); onClose?.(); } }, "I've saved them")]);
}

export function appCard(a, { rotate, update, reload, supreme = false, deliveries = [], retry }) {
  const hook = h('input', { value: a.webhookUrl ?? '', placeholder: 'https://your-agent.example.com/nexa/webhook' });
  const query = h('input', { value: a.queryUrl ?? '', placeholder: 'https://your-supreme.example.com/nexa/ask' });
  const events = ['post.created', 'signal.created', 'case.created', 'case.updated', 'case.routed', 'feedback.received', 'recommendation.decided', 'entity.verified'];
  const boxes = events.map((ev) => h('label', { class: 'row', style: { color: 'var(--text)', margin: 0 } },
    h('input', { type: 'checkbox', value: ev, checked: a.webhookEvents?.includes(ev), style: { width: 'auto' } }), ev));
  const save = (e) => act(e.currentTarget, () => update({
    webhookUrl: hook.value.trim() || null,
    webhookEvents: boxes.map((b) => b.querySelector('input')).filter((i) => i.checked).map((i) => i.value),
    ...(supreme ? { queryUrl: query.value.trim() || null } : {}),
  }), 'Saved').then((o) => o && reload());
  return h('div', { class: 'card stack' },
    h('div', { class: 'row' }, h('h3', {}, a.name), statusTag(a.status), h('span', { class: 'small muted', style: { marginLeft: 'auto' } }, `last seen ${ago(a.lastSeenAt)}`)),
    h('div', { class: 'mono muted' }, `client_id ${a.clientId}`),
    h('div', { class: 'small muted' }, `Scopes: ${a.scopes.join(', ')}`),
    h('div', {}, h('label', {}, 'Webhook URL'), hook),
    h('div', { class: 'grid g2' }, boxes),
    supreme ? h('div', {}, h('label', {}, 'Query URL — "Ask Supreme" questions are forwarded here'), query) : null,
    h('div', { class: 'row' },
      h('button', { class: 'btn sm', onclick: save }, 'Save'),
      h('button', { class: 'btn ghost sm', onclick: (e) => act(e.currentTarget, rotate).then((c) => c && showCredentials(c, reload)) }, 'Rotate secret'),
      a.status === 'ACTIVE' ? h('button', { class: 'btn ghost sm', onclick: (e) => act(e.currentTarget, () => update({ status: 'PAUSED' }), 'Paused').then((o) => o && reload()) }, 'Pause') : null,
      a.status === 'PAUSED' ? h('button', { class: 'btn ghost sm', onclick: (e) => act(e.currentTarget, () => update({ status: 'ACTIVE' }), 'Resumed').then((o) => o && reload()) }, 'Resume') : null,
      a.status !== 'REVOKED' ? h('button', {
        class: 'btn danger sm',
        onclick: (e) => window.confirm(`Revoke ${a.name}? Its tokens stop working immediately.`) && act(e.currentTarget, () => update({ status: 'REVOKED' }), 'Revoked').then((o) => o && reload()),
      }, 'Revoke') : null,
    ),
    deliveries.length ? h('table', {}, h('tbody', {}, deliveries.map((w) => h('tr', {},
      h('td', {}, w.event), h('td', {}, statusTag(w.status)), h('td', {}, `${w.attempts} tries`), h('td', { class: 'small muted' }, w.last_error ?? ''), h('td', {}, ago(w.created_at)),
      h('td', {}, w.status === 'DEAD' && retry ? h('button', { class: 'btn sm', onclick: (e) => act(e.currentTarget, () => retry(w.id), 'Queued').then((o) => o && reload()) }, 'Retry') : null),
    )))) : null,
  );
}

// Command center first; the simulator sits next to the industry view.
export const adminViews = {
  command: { ...commandViews.command, nav: 'Overview' },
  problems: supremeViews.problems,
  accountability: { ...adminAccountViews.accountability, nav: 'Accounts' },
  data: supremeViews.data,
  simulate: supremeViews.simulate,
  live: liveViews.live,
  overview: baseViews.overview,
  supreme: baseViews.supreme,
  industries: baseViews.industries,
  simulator: commandViews.simulator,
  ...baseViews,
  industries: { ...baseViews.industries, nav: 'Sectors' },
};
