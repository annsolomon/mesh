// Tiny helpers for the NEXA console. All text goes through textContent — never innerHTML —
// so nothing a user posts can inject markup here.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

// ── session + API ─────────────────────────────────────────────────────
const store = window.sessionStorage;
export const session = {
  get access() { return store.getItem('nx_access'); },
  get refresh() { return store.getItem('nx_refresh'); },
  get user() { try { return JSON.parse(store.getItem('nx_user') || 'null'); } catch { return null; } },
  save(s) { store.setItem('nx_access', s.accessToken); store.setItem('nx_refresh', s.refreshToken); store.setItem('nx_user', JSON.stringify(s.user)); },
  clear() { store.removeItem('nx_access'); store.removeItem('nx_refresh'); store.removeItem('nx_user'); },
};

export class ApiError extends Error {
  constructor(status, code, message, details) { super(message); this.status = status; this.code = code; this.details = details; }
}

let refreshing = null;
async function refresh() {
  if (!session.refresh) return false;
  refreshing ??= fetch('/api/v1/auth/refresh', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: session.refresh }),
  }).then(async (r) => {
    if (!r.ok) { session.clear(); return false; }
    session.save((await r.json()).data);
    return true;
  }).finally(() => { refreshing = null; });
  return refreshing;
}

export async function api(method, path, body, { retry = true } = {}) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (session.access) headers.authorization = `Bearer ${session.access}`;
  let res;
  try {
    res = await fetch(`/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'OFFLINE', 'Cannot reach the NEXA server');
  }
  if (res.status === 401 && retry && session.refresh && await refresh()) return api(method, path, body, { retry: false });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.success) {
    if (res.status === 401) { session.clear(); window.dispatchEvent(new Event('nx:signedout')); }
    const e = json?.error ?? {};
    throw new ApiError(res.status, e.code ?? 'ERROR', e.message ?? `Request failed (${res.status})`, e.details);
  }
  return json.data;
}
export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const patch = (p, b = {}) => api('PATCH', p, b);
export const del = (p, b) => api('DELETE', p, b);

// ── feedback ──────────────────────────────────────────────────────────
let toastTimer;
export function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3500);
}

/** Runs an async action from a button; disables it meanwhile and reports failures. */
export async function act(btn, fn, success) {
  if (btn) btn.disabled = true;
  try {
    const out = await fn();
    if (success) toast(typeof success === 'function' ? success(out) : success);
    return out;
  } catch (e) {
    const detail = e.details?.map?.((d) => `${d.path}: ${d.message}`).join('; ');
    toast(detail ? `${e.message} — ${detail}` : e.message);
    return undefined;
  } finally {
    if (btn) btn.disabled = false;
  }
}

export function modal(title, body, actions = []) {
  const bg = h('div', { class: 'modal-bg', onclick: (e) => { if (e.target === bg) close(); } });
  const close = () => bg.remove();
  bg.append(h('div', { class: 'modal', role: 'dialog', 'aria-label': title },
    h('div', { class: 'row between' }, h('h2', {}, title), h('button', { class: 'btn ghost sm', onclick: close }, 'Close')),
    body,
    actions.length ? h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, actions.map((a) => a(close))) : null,
  ));
  document.body.append(bg);
  return close;
}

// ── formatting ────────────────────────────────────────────────────────
export const pretty = (s) => String(s ?? '').replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
export const pct = (x) => `${Math.round((x ?? 0) * 100)}%`;
export function ago(iso) {
  if (!iso) return '—';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 45) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 604800) return `${Math.floor(s / 86400)}d`;
  return new Date(iso).toLocaleDateString();
}
export const when = (iso) => (iso ? new Date(iso).toLocaleString() : '—');

const STATUS_TONE = {
  RESOLVED: 'ok', CLOSED: 'ok', PARTIALLY_RESOLVED: 'info', MONITORING: 'info', ACTION_TAKEN: 'info',
  REOPENED: 'danger', UNRESOLVED: 'danger', BLOCKED: 'danger', DETECTED: 'warn', VERIFYING: 'warn',
  PENDING: 'warn', APPROVED: 'ok', REJECTED: 'danger', VERIFIED: 'ok', SUSPENDED: 'danger',
  ACTIVE: 'ok', PAUSED: 'warn', REVOKED: 'danger', DELIVERED: 'ok', DEAD: 'danger',
};
export const statusTag = (s) => h('span', { class: `tag ${STATUS_TONE[s] ?? 'violet'}` }, pretty(s).toUpperCase());
const SEV_TONE = { CRITICAL: 'danger', HIGH: 'warn', MODERATE: 'info', LOW: '' };
export const sevTag = (s) => h('span', { class: `tag ${SEV_TONE[s] ?? ''}` }, s);
export const demoTag = (isDemo) => (isDemo ? h('span', { class: 'tag warn' }, 'DEMO') : null);

export const stat = (label, value, hint) => h('div', { class: 'card stat' }, h('div', { class: 'l' }, label), h('div', { class: 'v' }, value), hint ? h('div', { class: 'small muted' }, hint) : null);

/** Voices-per-bucket bars; server-detected peaks are violet. Height = distinct people, never likes. */
export function voiceBars(series) {
  const max = Math.max(1, ...series.map((p) => p.voices));
  return h('div', { class: 'bars', role: 'img', 'aria-label': 'Distinct voices over time' },
    series.map((p) => h('div', {
      class: p.peak ? 'peak' : '',
      style: { height: `${(p.voices / max) * 100}%` },
      title: `${when(p.bucket)} · ${p.voices} voices${p.peak ? ` · PEAK (z=${p.z})` : ''}`,
    })));
}

export function pulseBlock(p) {
  if (!p) return h('div', { class: 'empty' }, 'No pulse data');
  return h('div', { class: 'stack' },
    h('div', { class: 'grid g4' },
      stat('Distinct voices', p.totals.voices),
      stat('Posts', p.totals.posts),
      stat('Describing issues', p.totals.issue_posts),
      stat('Arrived via mesh', pct(p.totals.meshShare)),
    ),
    h('div', { class: 'card stack' },
      h('div', { class: 'row between' }, h('h3', {}, `Voices per ${p.bucket}`), h('span', { class: 'small muted' }, `${p.window} · ${p.scope}`)),
      voiceBars(p.series),
      h('div', { class: 'small muted' }, p.method),
    ),
    p.peaks.length ? h('div', { class: 'card stack' },
      h('h3', {}, 'Peaks'),
      [...p.peaks].reverse().map((pk) => h('div', { class: 'row between' },
        h('div', {}, h('strong', {}, when(pk.bucket)), h('div', { class: 'small muted' },
          `Driven by ${pk.drivers.map((d) => `${pretty(d.topic).toLowerCase()}${d.place ? ` at ${d.place}` : ''} (${d.voices})`).join(', ') || 'mixed topics'}`)),
        h('span', { class: 'tag violet' }, `${pk.voices} voices · baseline ${pk.baseline} · z ${pk.z}`),
      )),
    ) : null,
    h('div', { class: 'card stack' },
      h('h3', {}, 'Share of voice'),
      p.topics.length ? p.topics.map((t) => h('div', { class: 'stack', style: { gap: '4px' } },
        h('div', { class: 'row between' },
          h('span', {}, pretty(t.topic)),
          h('span', { class: 'small muted' }, `${t.voices} voices · ${t.issuePosts} issue posts · sentiment ${t.sentiment} · `,
            h('span', { class: t.momentum > 0 ? 'tag ok' : t.momentum < 0 ? 'tag danger' : 'tag' }, `${t.momentum > 0 ? '▲' : t.momentum < 0 ? '▼' : '·'} ${pct(Math.abs(t.momentum))}`)),
        ),
        h('div', { class: 'share' }, h('div', { style: { width: pct(t.shareOfVoice) } })),
      )) : h('div', { class: 'muted' }, 'No topics yet'),
    ),
  );
}

export function responsivenessBlock(r) {
  if (!r) return null;
  return h('div', { class: 'stack' },
    h('div', { class: 'grid g4' },
      stat('Cases', r.cases),
      stat('Got a response', pct(r.responseRate), r.medianHoursToRespond != null ? `median ${r.medianHoursToRespond}h` : null),
      stat('Resolved', pct(r.resolutionRate), r.medianHoursToResolve != null ? `median ${r.medianHoursToResolve}h` : null),
      stat('Reopened', pct(r.reopenRate)),
    ),
    h('div', { class: 'card small' },
      `Community feedback: ${r.communityFeedback?.yes ?? 0} improved · ${r.communityFeedback?.partial ?? 0} partly · ${r.communityFeedback?.no ?? 0} not improved`),
  );
}

export function timeline(events) {
  const tone = { CREATED: 'var(--warn)', REPORT_ADDED: 'var(--warn)', ROUTED: 'var(--violet)', RESPONSE: 'var(--ok)', ACTION: 'var(--info)', OUTCOME: 'var(--ok)', FEEDBACK: 'var(--violet)', AI_ANALYSIS: '#b5a8ff', REOPEN_SUGGESTED: 'var(--danger)', NOTE: 'var(--muted)' };
  return h('div', { class: 'timeline' }, events.map((e) => h('div', { class: 'ev', style: { '--dot': tone[e.kind] ?? 'var(--muted)' } },
    h('div', { class: 'row' },
      h('strong', {}, pretty(e.kind)),
      e.kind === 'AI_ANALYSIS' ? h('span', { class: 'tag violet' }, 'AI · NOT A VERIFIED FACT') : null,
      e.public === false ? h('span', { class: 'tag' }, 'INTERNAL') : null,
      h('span', { class: 'small muted' }, `${e.actor?.label || e.actor?.type || ''} · ${ago(e.at)}`),
    ),
    e.message ? h('div', {}, e.message) : null,
  )));
}
