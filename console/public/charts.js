// Small SVG charts for the console. No libraries: the console's CSP only allows its own scripts.
const NS = 'http://www.w3.org/2000/svg';

export function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    // inline style attributes are blocked by the console CSP; CSSOM properties are not
    if (k === 'style') for (const decl of String(v).split(';')) { const [prop, ...val] = decl.split(':'); if (prop.trim()) el.style.setProperty(prop.trim(), val.join(':').trim()); }
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

export const reduceMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

export const LANE = {
  citizens: { color: 'var(--lane-citizens)', label: 'Citizens' },
  count: { color: 'var(--lane-count)', label: 'Counting' },
  industry: { color: 'var(--lane-industry)', label: 'Industry AI' },
  human: { color: 'var(--lane-human)', label: 'People decide' },
  org: { color: 'var(--lane-org)', label: 'Organisation' },
  community: { color: 'var(--lane-citizens)', label: 'Community' },
  supreme: { color: 'var(--lane-supreme)', label: 'Supreme' },
};

/** Area line with peak markers. points: [{ x: Date|string, y: number, peak?: bool }] */
export function areaChart(points, { height = 140, label = '' } = {}) {
  const w = 600; const h = height; const pad = 4;
  const max = Math.max(1, ...points.map((p) => p.y));
  const X = (i) => pad + (i / Math.max(1, points.length - 1)) * (w - pad * 2);
  const Y = (v) => h - pad - (v / max) * (h - pad * 2 - 14);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(p.y).toFixed(1)}`).join('');
  return s('svg', { viewBox: `0 0 ${w} ${h}`, class: 'chart', role: 'img', 'aria-label': label, preserveAspectRatio: 'none' },
    s('path', { d: `${line}L${X(points.length - 1)},${h - pad}L${X(0)},${h - pad}Z`, class: 'area' }),
    s('path', { d: line, class: 'line' }),
    points.map((p, i) => (p.peak ? s('g', {},
      s('line', { x1: X(i), x2: X(i), y1: Y(p.y), y2: h - pad, class: 'peak-rule' }),
      s('circle', { cx: X(i), cy: Y(p.y), r: 4, class: 'peak-dot' }, s('title', {}, `Peak: ${p.y} voices`))) : null)),
  );
}

/** Industry × day heat grid (HTML, so labels stay readable at any width). rows: [{ industry, days: [{ day, voices }] }] */
export function heatGrid(rows, { onPick } = {}) {
  const max = Math.max(1, ...rows.flatMap((r) => r.days.map((d) => d.voices)));
  const days = rows[0]?.days ?? [];
  const grid = document.createElement('div');
  grid.className = 'heat';
  grid.style.setProperty('--cols', days.length);
  const corner = document.createElement('div'); grid.append(corner);
  days.forEach((d, i) => {
    const t = document.createElement('div'); t.className = 'heat-day';
    t.textContent = i % 2 === 0 || i === days.length - 1 ? new Date(d.day).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
    grid.append(t);
  });
  for (const r of rows) {
    const label = document.createElement(onPick ? 'button' : 'div');
    label.className = 'heat-label';
    label.textContent = r.industry.charAt(0) + r.industry.slice(1).toLowerCase();
    if (onPick) label.addEventListener('click', () => onPick(r.industry));
    grid.append(label);
    for (const d of r.days) {
      const c = document.createElement('div');
      c.className = 'heat-cell';
      // square-root scale so one surge doesn't flatten every other day
      c.style.setProperty('--a', d.voices ? (0.12 + Math.sqrt(d.voices / max) * 0.88).toFixed(3) : '0.035');
      c.title = `${label.textContent}, ${new Date(d.day).toDateString()}: ${d.voices} people`;
      if (d.voices / max > 0.55) c.textContent = d.voices;
      grid.append(c);
    }
  }
  return grid;
}

/** Scatter "map" of open cases by coordinates (no tiles; positions are relative). */
export function caseMap(cases, { onPick } = {}) {
  const w = 520; const h = 360; const pad = 18;
  if (!cases.length) return s('svg', { viewBox: `0 0 ${w} ${h}`, class: 'map' }, s('text', { x: w / 2, y: h / 2, class: 'axis', 'text-anchor': 'middle' }, 'No open cases with a location'));
  // frame the bulk of the cases (5th–95th percentile) so one far-away case doesn't shrink the rest
  const q = (arr, f) => { const x = [...arr].sort((m, n) => m - n); return x[Math.min(x.length - 1, Math.max(0, Math.round(f * (x.length - 1))))]; };
  const lats = cases.map((c) => c.lat); const lngs = cases.map((c) => c.lng);
  const [a, b] = [q(lats, 0.05), q(lats, 0.95)]; const [c0, d] = [q(lngs, 0.05), q(lngs, 0.95)];
  const inView = cases.filter((x) => x.lat >= a - 0.02 && x.lat <= b + 0.02 && x.lng >= c0 - 0.02 && x.lng <= d + 0.02);
  const hidden = cases.length - inView.length;
  const spanLat = Math.max(b - a, 0.01); const spanLng = Math.max(d - c0, 0.01);
  const k = Math.min((w - pad * 2) / spanLng, (h - pad * 2) / spanLat);
  const ox = (w - spanLng * k) / 2; const oy = (h - spanLat * k) / 2;
  const maxV = Math.max(1, ...inView.map((x) => x.independent_reports));
  const sorted = [...inView].sort((x, y) => y.independent_reports - x.independent_reports);
  return s('svg', { viewBox: `0 0 ${w} ${h}`, class: 'map', role: 'img', 'aria-label': 'Open cases by location' },
    [0.25, 0.5, 0.75].map((f) => [s('line', { x1: 0, x2: w, y1: h * f, y2: h * f, class: 'grid' }), s('line', { y1: 0, y2: h, x1: w * f, x2: w * f, class: 'grid' })]),
    sorted.map((x) => {
      const cx = ox + (x.lng - c0) * k; const cy = h - (oy + (x.lat - a) * k);
      const r = 3 + Math.sqrt(x.independent_reports / maxV) * 16;
      const dot = s('circle', { cx, cy, r, class: `case-dot sev-${x.severity.toLowerCase()} ${x.responded ? 'answered' : x.routed ? 'routed' : 'waiting'}` },
        s('title', {}, `#${x.case_no} ${x.title} · ${x.place} · ${x.independent_reports} voices · ${x.responded ? 'answered' : x.routed ? 'routed, no answer yet' : 'not routed'}`));
      if (onPick) dot.addEventListener('click', () => onPick(x.id));
      return dot;
    }),
    hidden ? s('text', { x: w - 10, y: h - 10, class: 'axis', 'text-anchor': 'end' }, `${hidden} case(s) elsewhere not shown`) : null,
  );
}

/** The accountability funnel: each stage as a proportional bar. */
export function funnel(stages) {
  const top = Math.max(1, stages[0]?.value ?? 1);
  const wrap = document.createElement('div');
  wrap.className = 'funnel';
  stages.forEach((st, i) => {
    const row = document.createElement('div');
    row.className = `f-row ${st.tone ?? ''}`;
    const prev = i ? stages[i - 1].value : null;
    const name = document.createElement('div'); name.className = 'f-name'; name.textContent = st.label;
    const bar = document.createElement('div'); bar.className = 'f-bar';
    const fill = document.createElement('div'); fill.style.width = `${(st.value / top) * 100}%`; bar.append(fill);
    const val = document.createElement('div'); val.className = 'f-val'; val.textContent = st.value.toLocaleString();
    const drop = document.createElement('div'); drop.className = 'f-drop';
    drop.textContent = prev ? `${Math.round((st.value / Math.max(prev, 1)) * 100)}% of previous` : st.note ?? '';
    row.append(name, bar, val, drop);
    wrap.append(row);
  });
  return wrap;
}

/** Horizontal bars for a list of [label, value]. */
export function barList(items, { unit = '', max } = {}) {
  const m = max ?? Math.max(1, ...items.map((x) => x[1]));
  const wrap = document.createElement('div');
  wrap.className = 'barlist';
  for (const [label, value, tone] of items) {
    const row = document.createElement('div'); row.className = `bl-row ${tone ?? ''}`;
    const l = document.createElement('div'); l.className = 'bl-label'; l.textContent = label;
    const b = document.createElement('div'); b.className = 'bl-bar';
    const f = document.createElement('div'); f.style.width = `${Math.max(1, (value / m) * 100)}%`; b.append(f);
    const v = document.createElement('div'); v.className = 'bl-val'; v.textContent = `${Number(value).toLocaleString()}${unit}`;
    row.append(l, b, v); wrap.append(row);
  }
  return wrap;
}

/**
 * The voice field: one dot per person. Reporters light up, repeat reports appear as rings that
 * fold into the person who filed them, bystanders stay dim, likes pile up outside and never enter.
 */
export function voiceField({ reporters, repeats, bystanders, likes }) {
  const people = reporters + bystanders;
  const cols = Math.max(10, Math.ceil(Math.sqrt(people * 2.2)));
  const rows = Math.ceil(people / cols);
  const gap = 18; const w = cols * gap + 20; const h = rows * gap + 20;
  const dots = [];
  for (let i = 0; i < people; i++) {
    const x = 10 + (i % cols) * gap + gap / 2; const y = 10 + Math.floor(i / cols) * gap + gap / 2;
    const isReporter = i < reporters;
    dots.push(s('g', { class: `vf ${isReporter ? 'reporter' : 'bystander'}`, style: `--d:${(i / people) * 900}ms` },
      s('circle', { cx: x, cy: y, r: 5, class: 'vf-dot' }),
      isReporter && i < repeats ? s('circle', { cx: x, cy: y, r: 5, class: 'vf-ring', style: `--d:${1200 + (i / Math.max(repeats, 1)) * 600}ms` }) : null));
  }
  const svg = s('svg', { viewBox: `0 0 ${w} ${h}`, width: Math.round(w * 1.4), class: 'voicefield', role: 'img', 'aria-label': `${reporters} reporters, ${repeats} repeat reports, ${bystanders} bystanders` }, dots);
  const wrap = document.createElement('div');
  wrap.className = 'vf-wrap';
  const legend = document.createElement('div');
  legend.className = 'vf-legend';
  for (const [cls, text] of [['reporter', `${reporters} reported — each counts once`], ['ring', `${repeats} repeat reports folded in`], ['bystander', `${bystanders} only talked about it`], ['like', `${likes} likes — not counted`]]) {
    const item = document.createElement('span'); item.className = `vf-key ${cls}`; item.textContent = text; legend.append(item);
  }
  wrap.append(svg, legend);
  requestAnimationFrame(() => requestAnimationFrame(() => svg.classList.add('play')));
  return wrap;
}

export function sparkBars(values, { height = 36 } = {}) {
  const w = values.length * 8; const max = Math.max(1, ...values);
  return s('svg', { viewBox: `0 0 ${w} ${height}`, class: 'spark', preserveAspectRatio: 'none' },
    values.map((v, i) => s('rect', { x: i * 8 + 1, width: 6, y: height - (v / max) * height, height: Math.max(1, (v / max) * height), rx: 1.5 })));
}
