// Live — watch the city run: a live simulation streamed from the server over the console socket.
import { h, clear, get, post, act, toast, ago } from './lib.js';
import { LANE, s as svg } from './charts.js';

const COUNTERS = [
  ['people', 'People'], ['posts', 'Posts'], ['reports', 'Reports'], ['cases', 'Cases'], ['answered', 'Answered'],
  ['fixed', 'Marked fixed'], ['confirmed', 'Confirmed by people'], ['tagReplies', 'Tags answered'], ['surveyAnswers', 'Survey answers'], ['reports_to_supreme', 'Reports to Supreme'],
];
const FLOW = ['citizens', 'count', 'industry', 'human', 'org', 'community', 'supreme'];
const LANE_NAME = { citizens: 'Citizens', count: 'Counting', industry: 'Industry AI', human: 'People approve', org: 'Accounts act', community: 'Community', supreme: 'Supreme' };
const DOT = { report: 'd-report', post: 'd-post', tag: 'd-tag', answer: 'd-answer', fixed: 'd-fixed', verdict: 'd-verdict', route: 'd-route', reopen: 'd-reopen' };
const KIND = { COMPANY: 'Company', NGO: 'NGO', GOVERNMENT: 'Government office', REPRESENTATIVE: 'Public representative', ORGANIZATION: 'Organisation' };
const fmt = (sec) => `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s`;

export const liveViews = {
  live: {
    nav: 'Live', icon: '●', group: 'Monitor', wide: true,
    async render(ctx) {
      const root = h('div', { class: 'live' });
      let st = await get('/admin/sim/live');
      let speed = st.speed ?? 'normal';
      const events = [...(st.events ?? [])];
      const points = [];
      const laneHits = [];
      let filter = null;

      // ── header ──
      const pill = h('span', { class: 'live-pill' });
      const startBtn = h('button', { class: 'btn violet' });
      const speedSeg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Speed' });
      const drawSpeed = () => clear(speedSeg).append(...Object.entries(st.speeds ?? { slow: 20, normal: 60, fast: 180 }).map(([k, v]) =>
        h('button', { class: k === speed ? 'on' : '', role: 'radio', 'aria-checked': String(k === speed), disabled: st.running, title: `${v} actions a minute`,
          onclick: () => { speed = k; drawSpeed(); } }, k.charAt(0).toUpperCase() + k.slice(1))));
      const drawHead = () => {
        clear(pill).append(h('span', { class: `dot ${st.running ? 'on' : ''}` }),
          st.running ? `Running · ${fmt(st.seconds ?? 0)} · ${st.eventsLastMinute ?? 0} actions/min` : 'Stopped');
        startBtn.textContent = st.running ? 'Stop simulation' : 'Start live simulation';
        startBtn.className = st.running ? 'btn danger' : 'btn violet';
        drawSpeed();
      };
      startBtn.onclick = async (e) => {
        const r = await act(e.currentTarget, () => post(st.running ? '/admin/sim/live/stop' : '/admin/sim/live/start', st.running ? {} : { speed }));
        if (r) { st = { ...st, ...r, running: Boolean(r.running) }; drawHead(); if (!r.running) toast('Stopped. Simulated data stays until you remove it (Simulator → Full-scale city).'); }
      };

      // ── counters ──
      const tiles = new Map();
      const counters = h('div', { class: 'live-counters' }, COUNTERS.map(([k, label]) => {
        const v = h('div', { class: 'lc-v' }, '0');
        tiles.set(k, v);
        return h('div', { class: 'lc' }, v, h('div', { class: 'lc-l' }, label));
      }));
      const drawCounters = (stats = {}) => {
        for (const [k, el] of tiles) {
          const next = String(stats[k] ?? 0);
          if (el.textContent !== next) { el.textContent = next; el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
        }
      };

      // ── map ──
      const mapBox = h('div', { class: 'live-map' });
      const drawMap = () => {
        const W = 560; const H = 400; const pad = 30;
        if (!points.length) {
          clear(mapBox).append(h('div', { class: 'live-empty' }, st.running ? 'Waiting for the first reports…' : 'Start the simulation to see the city come alive.'));
          return;
        }
        const lat = points.map((p) => p.lat); const lng = points.map((p) => p.lng);
        const [a, b, c, d] = [Math.min(...lat), Math.max(...lat), Math.min(...lng), Math.max(...lng)];
        const k = Math.min((W - pad * 2) / Math.max(d - c, 0.02), (H - pad * 2) / Math.max(b - a, 0.02));
        const X = (x) => pad + (x - c) * k + (W - pad * 2 - (d - c) * k) / 2;
        const Y = (y) => H - (pad + (y - a) * k + (H - pad * 2 - (b - a) * k) / 2);
        const places = new Map();
        for (const p of points) if (p.place) {
          const q = places.get(p.place) ?? { n: 0, lat: 0, lng: 0 };
          places.set(p.place, { n: q.n + 1, lat: q.lat + p.lat, lng: q.lng + p.lng });
        }
        const now = Date.now();
        const el = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Where things are happening' },
          [...places].map(([name, q]) => svg('text', { x: X(q.lng / q.n), y: Y(q.lat / q.n) - 12, class: 'place', 'text-anchor': 'middle' }, name)),
          points.map((p) => {
            const age = (now - p.t) / 1000;
            return svg('g', { class: `pt ${DOT[p.kind] ?? 'd-post'} ${age < 2 ? 'new' : ''}` },
              svg('circle', { cx: X(p.lng), cy: Y(p.lat), r: p.kind === 'report' ? 3 + Math.min(10, Math.sqrt(p.voices ?? 1) * 2) : 3.5, style: `opacity:${Math.max(0.25, 1 - age / 240)}` }),
              age < 2 ? svg('circle', { cx: X(p.lng), cy: Y(p.lat), r: 6, class: 'ripple' }) : null);
          }));
        clear(mapBox).append(el);
      };

      // ── stream ──
      const chips = h('div', { class: 'live-filter' });
      const stream = h('ol', { class: 'live-stream', 'aria-live': 'polite' });
      const drawChips = () => clear(chips).append(
        h('button', { class: `fchip ${filter ? '' : 'on'}`, onclick: () => { filter = null; drawChips(); drawStream(); } }, 'Everything'),
        ...FLOW.map((l) => h('button', { class: `fchip ${filter === l ? 'on' : ''}`, style: { '--lane': LANE[l].color }, onclick: () => { filter = l; drawChips(); drawStream(); } }, LANE_NAME[l])));
      const row = (e) => h('li', { class: 'ev-row', style: { '--lane': (LANE[e.lane] ?? LANE.count).color } },
        h('span', { class: 'ev-lane' }, LANE_NAME[e.lane] ?? e.lane),
        h('span', { class: 'ev-text' }, e.text),
        h('time', { class: 'ev-time', datetime: e.at }, new Date(e.at).toLocaleTimeString()),
        e.caseId ? h('button', { class: 'ev-open', onclick: () => ctx.go('case', e.caseId), title: 'Open case' }, '→') : null);
      const drawStream = () => clear(stream).append(...events.filter((e) => !filter || e.lane === filter).slice(0, 60).map(row));

      // ── flow (last 60 s by lane) and funnel ──
      const flow = h('div', { class: 'live-flow' });
      const funnelBox = h('div', { class: 'live-funnel' });
      const drawFlow = (stats = {}) => {
        const cut = Date.now() - 60e3;
        while (laneHits.length && laneHits[0].t < cut) laneHits.shift();
        const counts = Object.fromEntries(FLOW.map((l) => [l, laneHits.filter((x) => x.lane === l).length]));
        const max = Math.max(1, ...Object.values(counts));
        clear(flow).append(...FLOW.map((l) => h('div', { class: 'fl', style: { '--lane': LANE[l].color } },
          h('div', { class: 'fl-bar' }, h('div', { style: { height: `${(counts[l] / max) * 100}%` } })),
          h('div', { class: 'fl-n' }, counts[l]), h('div', { class: 'fl-l' }, LANE_NAME[l]))));
        const steps = [['Reports', stats.reports], ['Cases', stats.cases], ['Routed', stats.routed], ['Answered', stats.answered], ['Marked fixed', stats.fixed], ['Confirmed', stats.confirmed]];
        const top = Math.max(1, steps[0][1] ?? 0);
        clear(funnelBox).append(...steps.map(([l, v]) => h('div', { class: 'fu' }, h('span', {}, l),
          h('div', { class: 'fu-bar' }, h('div', { style: { width: `${((v ?? 0) / top) * 100}%` } })), h('strong', {}, v ?? 0))));
      };

      const accountsBox = h('div', { class: 'live-accounts' });
      const drawAccounts = () => clear(accountsBox).append(...(st.accounts ?? []).map((a) => h('div', { class: 'acc' },
        h('strong', {}, a.name), h('span', { class: 'muted' }, `@${a.handle} · ${KIND[a.kind] ?? a.kind}`))));

      const add = (e) => {
        events.unshift(e);
        events.length = Math.min(events.length, 200);
        laneHits.push({ t: Date.now(), lane: e.lane });
        if (Number.isFinite(e.lat) && Number.isFinite(e.lng)) {
          points.push({ t: Date.now(), lat: e.lat, lng: e.lng, kind: e.kind, place: e.place, voices: e.voices });
          if (points.length > 220) points.shift();
        }
        if (e.stats) drawCounters(e.stats);
        if (['start', 'setup', 'stop'].includes(e.kind)) get('/admin/sim/live').then((x) => { st = x; drawHead(); drawAccounts(); }).catch(() => {});
        if (!filter || e.lane === filter) stream.prepend(row(e));
        while (stream.children.length > 60) stream.lastChild.remove();
      };
      for (const e of [...events].reverse()) { if (Number.isFinite(e.lat)) points.push({ t: Date.parse(e.at), lat: e.lat, lng: e.lng, kind: e.kind, place: e.place, voices: e.voices }); }

      const onLive = (ev) => { if (ev.detail?.event === 'sim.live') add(ev.detail.data); };
      window.addEventListener('nx:live', onLive);
      const timer = setInterval(async () => {
        if (!document.body.contains(root)) { clearInterval(timer); window.removeEventListener('nx:live', onLive); return; }
        try { const x = await get('/admin/sim/live'); st = x; drawHead(); drawFlow(x.stats); if (!x.running) drawCounters(x.stats); } catch { /* keep going */ }
        drawMap();
      }, 2000);

      drawHead(); drawCounters(st.stats); drawChips(); drawStream(); drawMap(); drawFlow(st.stats); drawAccounts();

      root.append(
        h('div', { class: 'head' }, h('div', { class: 'grow' }, h('h2', {}, 'Live'), h('div', { class: 'sub' }, 'A simulated city running through the real system, step by step.')),
          pill, speedSeg, startBtn),
        counters,
        h('div', { class: 'live-grid' },
          h('section', { class: 'panel' }, h('header', {}, h('h3', {}, 'Where it is happening'), h('div', { class: 'panel-aside legend' },
            h('span', { class: 'lg d-report' }, 'report'), h('span', { class: 'lg d-tag' }, 'tag'), h('span', { class: 'lg d-answer' }, 'answer'), h('span', { class: 'lg d-post' }, 'post'))), mapBox),
          h('section', { class: 'panel' }, h('header', {}, h('h3', {}, 'What is happening')), chips, stream)),
        h('div', { class: 'live-grid' },
          h('section', { class: 'panel' }, h('header', {}, h('h3', {}, 'Who is acting'), h('span', { class: 'muted small' }, 'last 60 seconds')), flow),
          h('section', { class: 'panel' }, h('header', {}, h('h3', {}, 'From report to confirmed fix')), funnelBox,
            h('h3', { class: 'mt' }, 'Simulated accounts'), accountsBox,
            h('p', { class: 'small muted' }, 'Everything here is tagged as simulated, never reaches connected AI, and stops by itself after an hour. Remove it with “Remove simulated data”.'))),
      );
      return root;
    },
  },
};

export { ago };
