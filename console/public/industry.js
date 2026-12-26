// NEXA Industry — the portal for accounts (companies, NGOs, government offices, public representatives).
// Same API as the console, its own port (8081) and its own interface: one inbox, the account's data,
// surveys, and everything between the account and Supreme.
import { h, $, clear, session, get, post, toast, act, ago, pretty, pct } from './lib.js';
import { orgViews } from './org.js';
import { orgAccountViews, tagCard } from './accounts.js';
import { caseRow, recCard } from './admin.js';
import { dataView, tile } from './dataview.js';

const app = $('#app');
const KIND = { COMPANY: 'Company', NGO: 'NGO', GOVERNMENT: 'Government office', REPRESENTATIVE: 'Public representative', ORGANIZATION: 'Organisation' };
const n = (v) => (v == null ? '–' : Number(v).toLocaleString());
const head = (title, sub, ...right) => h('div', { class: 'p-head' }, h('div', { class: 'grow' }, h('h1', {}, title), sub ? h('p', {}, sub) : null), ...right);
const card = (title, aside, ...body) => h('section', { class: 'p-card' }, h('header', {}, h('h2', {}, title), aside ?? null), ...body);

function renderLogin(message) {
  clear(app);
  const login = h('input', { id: 'login', autocomplete: 'username', placeholder: 'your account handle or email' });
  const password = h('input', { id: 'password', type: 'password', autocomplete: 'current-password' });
  const btn = h('button', { class: 'btn accent big', type: 'submit' }, 'Sign in');
  const form = h('form', {
    class: 'p-login',
    onsubmit: async (e) => {
      e.preventDefault();
      const s = await act(btn, () => post('/auth/login', { login: login.value.trim(), password: password.value }));
      if (!s) return;
      if (s.user.role === 'ADMIN') { toast('The Supreme team uses the NEXA Console.'); return; }
      if (s.user.role !== 'VERIFIED') { toast('This portal is for verified accounts. Citizens use the NEXA app; apply for an account in the app’s settings.'); return; }
      session.save(s);
      start();
    },
  },
  h('div', { class: 'p-brand' }, h('img', { src: 'nexa-mark.svg', alt: '' }), h('span', {}, 'NEXA'), h('b', {}, 'Industry')),
  h('h1', {}, 'Your account’s workspace'),
  h('p', { class: 'muted' }, 'For companies, NGOs, government offices and public representatives: everything people raise with you, your Industry AI’s drafts, your data, and your reports to Supreme.'),
  message ? h('div', { class: 'chip warn' }, message) : null,
  h('label', { for: 'login' }, 'Handle or email'), login,
  h('label', { for: 'password' }, 'Password'), password,
  btn,
  h('p', { class: 'small muted' }, 'Demo accounts (after seeding): ward_office · infra_ops · route_ops / nexa-demo-123'));
  app.append(h('div', { class: 'p-center' }, form));
  login.focus();
}

// ── pages ────────────────────────────────────────────────────────────
async function inbox(ctx) {
  const [ov, tags, recs, cases] = await Promise.all([
    get('/verified/overview'), get('/verified/mentions?status=open'), get('/verified/recommendations'), get('/verified/cases?status=ROUTED').catch(() => ({ items: [] })),
  ]);
  const waiting = (cases.items ?? []).filter((c) => c.status === 'ROUTED');
  const a = ov.accountability;
  const total = recs.items.length + tags.items.length + waiting.length;
  return h('div', { class: 'p-page' },
    head('Inbox', total ? `${total} thing${total === 1 ? '' : 's'} need you.` : 'Nothing needs you right now.'),
    h('div', { class: 'p-tiles' },
      tile('AI drafts to approve', recs.items.length, () => ctx.go('inbox')),
      tile('Tags waiting', a.open_tags, () => ctx.go('inbox')),
      tile('Cases waiting for a first answer', waiting.length, () => ctx.go('cases')),
      tile('Open surveys', a.open_surveys, () => ctx.go('surveys')),
      tile('Unread briefs from Supreme', a.unread_briefs, () => ctx.go('supreme')),
      tile('Open audit findings', a.audit_open, () => ctx.go('supreme', 'audit'), a.audit_open ? 'warn' : '')),
    h('div', { class: 'p-cols' },
      card('Your Industry AI drafted', h('span', { class: 'muted small' }, 'approve, edit or reject'),
        recs.items.length ? h('div', { class: 'stack' }, recs.items.map((r) => recCard(r, (id) => `/verified/recommendations/${id}/decide`, () => ctx.go('inbox'))))
          : h('p', { class: 'muted' }, 'No drafts waiting. Connect your Industry AI under Settings to get drafts for every tag and case.')),
      h('div', { class: 'stack' },
        card('People who tagged you', h('span', { class: 'muted small' }, `@${ov.entity.handle}`),
          tags.items.length ? h('div', { class: 'stack' }, tags.items.slice(0, 8).map((t) => tagCard(t, ctx))) : h('p', { class: 'muted' }, 'No tags waiting.')),
        card('Cases waiting for your first answer', null,
          waiting.length ? h('div', {}, waiting.map((c) => caseRow(c, () => ctx.go('case', c.id)))) : h('p', { class: 'muted' }, 'Every case has an answer.')))));
}


async function data(ctx, arg) {
  const days = Number(arg) || 7;
  const v = await dataView({ api: '/verified/data', filters: { days }, onFilter: (f) => ctx.go('data', String(f.days)) });
  return h('div', { class: 'p-page' },
    head('Your data', 'Everything people said in your field, in your area and to you — counted once per person, never shown with names.', ...v.controls),
    v.body);
}

async function supreme(ctx, arg) {
  const tab = ['briefs', 'reports', 'audit'].includes(arg) ? arg : 'briefs';
  const body = await orgAccountViews[tab].render({ ...ctx, go: (k, a) => (['briefs', 'reports', 'audit'].includes(k) ? ctx.go('supreme', k) : ctx.go(k, a)) });
  return h('div', { class: 'p-page' },
    head('Supreme', 'What Supreme tells you, what you report to it, and how it audits your answers.',
      h('div', { class: 'seg' }, [['briefs', 'Briefs'], ['reports', 'Your reports'], ['audit', 'Audit']].map(([k, l]) => h('button', { class: k === tab ? 'on' : '', onclick: () => ctx.go('supreme', k) }, l)))),
    h('div', { class: 'p-embed' }, body));
}

// console views reused inside the portal; their own header becomes the page header
const embed = (view) => async (ctx, arg) => h('div', { class: 'p-page p-embed' }, await view.render(ctx, arg));

const PAGES = {
  inbox: { label: 'Inbox', render: inbox },
  cases: { label: 'Cases', render: embed(orgViews.cases) },
  case: { parent: 'cases', render: embed(orgViews.case) },
  data: { label: 'Data', render: data },
  surveys: { label: 'Surveys', render: embed(orgAccountViews.surveys) },
  supreme: { label: 'Supreme', render: supreme },
  settings: { label: 'Settings', render: embed(orgViews.agent) },
};

async function start() {
  if (!session.user) return renderLogin();
  if (session.user.role !== 'VERIFIED') { session.clear(); return renderLogin('This portal is for verified accounts.'); }
  let ov;
  try { ov = await get('/verified/overview'); } catch (e) { session.clear(); return renderLogin(e.message); }
  const main = h('main', { class: 'p-main' });
  const tabs = new Map();
  const ctx = {
    org: ov,
    go: (key, arg) => { location.hash = `#/${key}${arg ? `/${encodeURIComponent(arg)}` : ''}`; },
    refreshBadges: () => {},
  };
  const bar = h('header', { class: 'p-bar' },
    h('div', { class: 'p-brand' }, h('img', { src: 'nexa-mark.svg', alt: '' }), h('span', {}, 'NEXA'), h('b', {}, 'Industry')),
    h('nav', { class: 'p-tabs', 'aria-label': 'Sections' }, Object.entries(PAGES).filter(([, p]) => p.label).map(([k, p]) => {
      const b = h('button', { onclick: () => ctx.go(k) }, p.label);
      tabs.set(k, b);
      return b;
    })),
    h('div', { class: 'p-who' },
      h('div', {}, h('strong', {}, ov.entity.name), h('div', { class: 'small muted' }, `${KIND[ov.entity.kind] ?? 'Account'} · @${ov.entity.handle}`)),
      h('button', { class: 'btn ghost sm', onclick: () => { post('/auth/logout', { refreshToken: session.refresh }).catch(() => {}); session.clear(); renderLogin(); } }, 'Sign out')));
  clear(app).append(h('div', { class: 'p-shell' }, bar, main));

  const route = async () => {
    const [name, ...rest] = location.hash.replace(/^#\/?/, '').split('/');
    const key = PAGES[name] ? name : 'inbox';
    const arg = rest.length ? decodeURIComponent(rest.join('/')) : undefined;
    for (const [k, b] of tabs) b.classList.toggle('on', k === key || PAGES[key].parent === k);
    clear(main).append(h('div', { class: 'p-page muted' }, 'Loading…'));
    try {
      clear(main).append(await PAGES[key].render(ctx, arg));
    } catch (e) {
      clear(main).append(h('div', { class: 'p-page' }, head('Could not load this page', e.message)));
    }
    window.scrollTo(0, 0);
  };
  window.onhashchange = route;
  route();
}

window.addEventListener('nx:signedout', () => renderLogin('Your session ended. Please sign in again.'));
start();

export { ago, pct };
