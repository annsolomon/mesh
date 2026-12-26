// NEXA Console — one app, two panels:
//   • Admin + Supreme (role ADMIN): the whole system, the Supreme AI, every approval queue.
//   • Verified organisation (role VERIFIED): only cases routed to that organisation, its AI agent.
import { h, $, clear, session, post, get, toast, act } from './lib.js';
import { adminViews } from './admin.js';
import { orgViews } from './org.js';

const app = $('#app');
const live = [];
let socket;
let connected = false;

// Sidebar sections. Views not listed stay reachable by link (a case, the old overview).
const GROUPS = {
  ADMIN: [
    ['Supreme', ['command', 'problems', 'accountability', 'data', 'simulate', 'supreme']],
    ['Work', ['recommendations', 'cases']],
    ['Manage', ['organisations', 'users', 'moderation', 'ai', 'industries']],
    ['System', ['webhooks', 'audit', 'health']],
  ],
  VERIFIED: [
    ['Work', ['overview', 'cases', 'approvals', 'tags']],
    ['Community', ['surveys']],
    ['Supreme', ['reports', 'briefs', 'audit']],
    ['Settings', ['agent']],
  ],
};

function renderLogin(message) {
  clear(app);
  const login = h('input', { id: 'login', autocomplete: 'username', placeholder: 'admin@nexa.local' });
  const password = h('input', { id: 'password', type: 'password', autocomplete: 'current-password' });
  const btn = h('button', { class: 'btn violet', type: 'submit' }, 'Sign in');
  const form = h('form', {
    class: 'login',
    onsubmit: async (e) => {
      e.preventDefault();
      const s = await act(btn, () => post('/auth/login', { login: login.value.trim(), password: password.value }));
      if (!s) return;
      if (s.user.role !== 'ADMIN' && s.user.role !== 'VERIFIED') {
        toast('This console is for NEXA admins and verified organisations. Use the mobile app.');
        return;
      }
      session.save(s);
      start();
    },
  },
  h('img', { src: 'nexa-mark.svg', alt: '' }),
  h('h1', {}, 'NEXA Console'),
  h('p', { class: 'muted' }, 'For the NEXA admin team and verified organisations. Citizens use the mobile app.'),
  message ? h('div', { class: 'tag warn' }, message) : null,
  h('div', {}, h('label', { for: 'login' }, 'Email or handle'), login),
  h('div', {}, h('label', { for: 'password' }, 'Password'), password),
  btn,
  h('p', { class: 'small muted' }, 'Local dev: admin@nexa.local / nexa-admin-123 · demo org: infra_ops / nexa-demo-123 (after npm run seed).'));
  app.append(h('div', { class: 'center' }, form));
  login.focus();
}

function connectLive(onEvent) {
  try { socket?.close(); } catch { /* ignore */ }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  socket = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(session.access)}`);
  socket.onmessage = (m) => {
    try {
      const evt = JSON.parse(m.data);
      if (evt.event === 'hello') return;
      live.unshift({ ...evt, at: evt.at ?? new Date().toISOString() });
      live.length = Math.min(live.length, 40);
      window.dispatchEvent(new CustomEvent('nx:live', { detail: evt }));
      onEvent(evt);
    } catch { /* ignore malformed */ }
  };
  socket.onopen = () => { connected = true; window.dispatchEvent(new CustomEvent('nx:socket')); };
  socket.onclose = (e) => {
    connected = false;
    window.dispatchEvent(new CustomEvent('nx:socket'));
    if (e.code === 4401 || !session.access) return;
    setTimeout(() => session.access && connectLive(onEvent), 5000);
  };
}

async function start() {
  const user = session.user;
  if (!user) return renderLogin();
  const isAdmin = user.role === 'ADMIN';
  let views = isAdmin ? adminViews : orgViews;
  let org = null;
  if (!isAdmin) {
    org = await get('/verified/overview').catch((e) => { renderLogin(e.message); return null; });
    if (!org) return;
  }

  const main = h('main', { class: 'main' });
  const navButtons = new Map();
  const badges = {};

  const ctx = {
    user, org,
    go: (name, arg) => { location.hash = arg ? `${name}/${encodeURIComponent(arg)}` : name; },
    refreshBadges: async () => {
      try {
        const counts = isAdmin
          ? (await get('/admin/overview?window=24h')).counts
          : await get('/verified/overview').then((o) => ({ pending_recommendations: o.pendingRecommendations, open_tags: o.accountability.open_tags, unread_briefs: o.accountability.unread_briefs, audit_open: o.accountability.audit_open }));
        for (const [k, el] of Object.entries(badges)) {
          const n = counts[k] ?? 0;
          el.textContent = n;
          el.style.display = n ? '' : 'none';
        }
      } catch { /* badges are best-effort */ }
    },
  };

  const navButton = (key, v) => {
    const badge = v.badge ? h('span', { class: 'count', style: { display: 'none' } }, '0') : null;
    if (badge) badges[v.badge] = badge;
    const b = h('button', { class: 'nav', onclick: () => ctx.go(key) }, h('span', { class: 'ic', 'aria-hidden': 'true' }, v.icon), h('span', { class: 'label' }, v.nav), badge);
    navButtons.set(key, b);
    return b;
  };
  const groups = GROUPS[user.role] ?? [];
  const listed = new Set(groups.flatMap(([, keys]) => keys));
  // pages reachable by link only (not in the menu)
  const HIDDEN = new Set(['overview', 'live', 'simulator']);
  const extra = Object.entries(views).filter(([k, v]) => v.nav && !listed.has(k) && !(isAdmin && HIDDEN.has(k)));
  const liveDot = h('span', { class: 'conn' });
  const drawConn = () => { liveDot.className = `conn ${connected ? 'on' : ''}`; liveDot.title = connected ? 'Live updates connected' : 'Live updates reconnecting…'; };
  window.addEventListener('nx:socket', drawConn);
  drawConn();
  const side = h('nav', { class: 'side', 'aria-label': 'Console sections' },
    h('div', { class: 'brand' }, h('img', { src: 'nexa-mark.svg', alt: '' }), h('span', {}, 'NEXA'), h('span', { class: 'brand-role' }, isAdmin ? 'Supreme' : 'Account'), liveDot),
    h('div', { class: 'nav-scroll' },
      ...groups.map(([label, keys]) => h('div', { class: 'nav-group' }, h('div', { class: 'nav-h' }, label),
        keys.filter((k) => views[k]?.nav).map((k) => navButton(k, views[k])))),
      extra.length ? h('div', { class: 'nav-group' }, h('div', { class: 'nav-h' }, 'More'), extra.map(([k, v]) => navButton(k, v))) : null),
    h('div', { class: 'who' },
      h('div', { class: 'avatar' }, (user.name ?? '?').slice(0, 1).toUpperCase()),
      h('div', { class: 'meta' },
        h('div', { class: 'who-name' }, user.name),
        h('div', { class: 'small muted' }, org ? org.entity.name : `@${user.handle}`)),
      h('button', { class: 'btn ghost sm', title: 'Sign out', onclick: () => { post('/auth/logout', { refreshToken: session.refresh }).catch(() => {}); session.clear(); socket?.close(); renderLogin(); } }, 'Sign out'),
    ),
  );
  const shell = h('div', { class: 'shell' }, side, main);
  clear(app).append(shell);

  const route = async () => {
    const [name, ...rest] = location.hash.replace(/^#\/?/, '').split('/');
    const key = views[name] ? name : Object.keys(views)[0];
    const arg = rest.length ? decodeURIComponent(rest.join('/')) : undefined;
    for (const [k, b] of navButtons) b.classList.toggle('active', k === key || views[key].parent === k);
    clear(main).append(h('div', { class: 'empty' }, 'Loading…'));
    try {
      const node = await views[key].render(ctx, arg);
      clear(main).append(node);
    } catch (e) {
      clear(main).append(h('div', { class: 'empty' }, h('h2', {}, 'Could not load this view'), h('p', {}, e.message)));
    }
    ctx.refreshBadges();
  };
  window.onhashchange = route;
  let badgeTimer = null;
  connectLive(() => { clearTimeout(badgeTimer); badgeTimer = setTimeout(() => ctx.refreshBadges(), 1500); });
  route();
}

window.addEventListener('nx:signedout', () => renderLogin('Your session ended. Please sign in again.'));
start();
