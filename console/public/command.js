// Command center + simulator (admin).
import { h, clear, get, post, del, act, toast, pretty, pct, ago, statusTag, sevTag } from './lib.js';
import { LANE, areaChart, barList, caseMap, funnel, heatGrid, reduceMotion, sparkBars, voiceField } from './charts.js';

const n = (v) => Number(v ?? 0).toLocaleString();
const low = (t) => pretty(t).toLowerCase();
const kpi = (label, value, note, tone = '') => h('div', { class: `kpi ${tone}` }, h('div', { class: 'kpi-v' }, value), h('div', { class: 'kpi-l' }, label), note ? h('div', { class: 'kpi-n' }, note) : null);
const panel = (title, aside, ...body) => h('section', { class: 'panel' }, h('header', {}, h('h3', {}, title), aside ? h('div', { class: 'panel-aside' }, aside) : null), ...body);

// ── command center ────────────────────────────────────────────────────
async function renderCommand(ctx) {
  const d = await get('/admin/command');
  const f = d.funnel;
  const k = d.kpi;
  const levelRow = (lane, name, count, detail) => h('div', { class: 'level' },
    h('span', { class: 'lane-mark', style: { '--lane': LANE[lane].color } }),
    h('div', { class: 'level-body' }, h('div', { class: 'level-name' }, name), h('div', { class: 'muted small' }, detail)),
    h('div', { class: 'level-count' }, count));
  const covered = d.levels.coverage.filter((c) => c.industryAi).length;

  return h('div', { class: 'cc' },
    h('div', { class: 'head' }, h('h2', { class: 'grow' }, 'Command center'),
      h('span', { class: 'small muted' }, `Updated ${new Date(d.generatedAt).toLocaleTimeString()}`),
      h('button', { class: 'btn ghost sm', onclick: () => ctx.go('command', String(Date.now())) }, 'Refresh')),

    h('div', { class: 'kpis' },
      kpi('People heard in 24 h', n(k.voices_24h), `${n(k.posts_24h)} posts, ${n(k.mesh_24h)} over the mesh`),
      kpi('Reports in 24 h', n(k.reports_24h)),
      kpi('Open cases', n(k.open_cases), `${n(k.unrouted)} not routed yet`),
      kpi('Unheard', n(k.unheard), 'no response after 24 h', k.unheard ? 'alert' : ''),
      kpi('Waiting for a person', n(k.pending), 'AI proposals to decide', k.pending ? 'attn' : ''),
      kpi('Organisations', n(k.organisations), `${n(k.people)} accounts`),
    ),

    panel('Is the system listening?', h('span', { class: 'muted small' }, 'Cases opened in the last 30 days'),
      funnel([
        { label: 'Reported', value: f.reported, note: 'cases formed from reports' },
        { label: 'Routed to an organisation', value: f.routed },
        { label: 'Got an official response', value: f.responded },
        { label: 'Work done', value: f.acted },
        { label: 'Marked fixed', value: f.resolved },
        { label: 'Confirmed by the people who reported it', value: f.confirmed, tone: 'good' },
      ]),
      f.reopened ? h('p', { class: 'small muted' }, `${n(f.reopened)} case(s) were reopened because the community said the fix did not work.`) : null,
      h('div', { class: 'row', style: { marginTop: '10px' } },
        h('span', { class: 'chip' }, `Median ${d.responsiveness.medianHoursToRespond ?? '–'} h to respond`),
        h('span', { class: 'chip' }, `Median ${d.responsiveness.medianHoursToResolve ?? '–'} h to resolve`),
        h('span', { class: 'chip' }, `${pct(d.responsiveness.reopenRate)} reopened`)),
    ),

    h('div', { class: 'cc-split' },
      panel('Where open cases are', h('span', { class: 'muted small' }, 'Size is independent voices'),
        caseMap(d.map, { onPick: (id) => ctx.go('case', id) }),
        h('div', { class: 'map-key' },
          h('span', { class: 'mk waiting' }, 'Not routed'), h('span', { class: 'mk routed' }, 'Routed, no answer'), h('span', { class: 'mk answered' }, 'Answered'),
          h('span', { class: 'mk crit' }, 'Critical outline'))),
      panel('Three AI levels', null,
        levelRow('supreme', 'Supreme', d.levels.supreme, d.sweep?.last_complete ? `Last full sweep ${ago(d.sweep.last_complete)}` : 'No sweep completed yet'),
        levelRow('industry', 'Industry AI', d.levels.industry, `${covered} of ${d.levels.coverage.length} industries have one listening`),
        h('div', { class: 'coverage' }, d.levels.coverage.map((c) => h('button', {
          class: `cov ${c.industryAi ? 'on' : ''}`, title: c.industryAi ? 'Industry AI listening' : 'No industry AI — Supreme covers routing',
          onclick: () => ctx.go('industries', `${c.industry}:7d`),
        }, pretty(c.industry)))),
        levelRow('org', 'Organisation agents', d.levels.organisation, 'Draft responses for their own cases'),
        h('p', { class: 'small muted' }, 'Built-in engines answer for any level with no AI connected. Every proposal waits for a person.'),
      ),
    ),

    panel('Pulse wall', h('span', { class: 'muted small' }, 'Distinct people per industry per day. Select a row to open that industry.'),
      h('div', { class: 'scroll-x' }, heatGrid(d.matrix, { onPick: (i) => ctx.go('industries', `${i}:7d`) }))),

    panel('Voices this week', h('span', { class: 'muted small' }, `${n(d.pulse.totals.voices)} people · ${d.pulse.peaks.length} peak(s)`),
      areaChart(d.pulse.series.map((b) => ({ x: b.bucket, y: b.voices, peak: b.peak })), { label: 'Distinct voices per hour, 7 days' }),
      d.pulse.peaks.length ? h('div', { class: 'peaks' }, [...d.pulse.peaks].reverse().slice(0, 4).map((p) => h('div', { class: 'peak' },
        h('strong', {}, new Date(p.bucket).toLocaleString(undefined, { weekday: 'short', hour: 'numeric' })),
        h('span', {}, `${p.voices} people, usually about ${Math.round(p.baseline)}`),
        h('span', { class: 'muted' }, p.drivers.map((x) => `${x.topic === 'GENERAL' ? 'everyday posts' : low(x.topic)}${x.place ? ` at ${x.place}` : ''}`).join(', '))))) : null),

    h('div', { class: 'cc-split' },
      panel('Unheard', h('button', { class: 'btn ghost sm', onclick: () => ctx.go('cases') }, 'All cases'),
        d.responsiveness.unheard.length
          ? h('div', { class: 'stack' }, d.responsiveness.unheard.map((u) => h('button', { class: 'unheard', onclick: () => ctx.go('case', u.id) },
            h('span', { class: 'u-voices' }, u.independent_reports), h('span', { class: 'u-title' }, `#${u.case_no} ${u.title}`),
            h('span', { class: 'muted small' }, `${u.place} · reported ${ago(u.created_at)}`), sevTag(u.severity))))
          : h('p', { class: 'muted' }, 'Every case has an official response within the window.')),
      panel('Simulations', h('button', { class: 'btn violet sm', onclick: () => ctx.go('simulator') }, 'Open simulator'),
        d.simulatorEnabled ? null : h('p', { class: 'small muted' }, 'The simulator is turned off on this server.'),
        d.simulations.length ? h('div', { class: 'stack' }, d.simulations.map((r) => h('div', { class: 'row between' },
          h('span', {}, r.kind === 'LOAD' ? `Full-scale, ${r.label.toLowerCase()}` : r.label), h('span', { class: 'row' }, statusTag(r.status), h('span', { class: 'small muted' }, ago(r.created_at))))))
          : h('p', { class: 'muted small' }, 'No simulations yet. Run one to see the whole loop with realistic volume.')),
    ),
  );
}

// ── simulator ─────────────────────────────────────────────────────────
const SCENARIO_DEFAULTS = { reporters: 40, repeats: 8, bystanders: 20, likes: 120, spreadMinutes: 90, outcome: 'not_fixed', joinExisting: false };

function slider(label, key, state, max, note) {
  const out = h('output', {}, state[key]);
  const input = h('input', { type: 'range', min: key === 'reporters' ? 1 : 0, max, value: state[key], 'aria-label': label,
    oninput: (e) => { state[key] = Number(e.target.value); out.textContent = e.target.value; } });
  return h('div', { class: 'field' }, h('div', { class: 'row between' }, h('label', {}, label), out), input, note ? h('div', { class: 'hint' }, note) : null);
}

function segmented(options, value, onChange, variant = '') {
  const wrap = h('div', { class: `seg ${variant}`, role: 'radiogroup' });
  for (const [v, label] of options) {
    const b = h('button', { class: v === value ? 'on' : '', role: 'radio', 'aria-checked': String(v === value), onclick: () => {
      for (const x of wrap.children) { x.classList.remove('on'); x.setAttribute('aria-checked', 'false'); }
      b.classList.add('on'); b.setAttribute('aria-checked', 'true'); onChange(v);
    } }, label);
    wrap.append(b);
  }
  return wrap;
}

function stepRow(step, i) {
  const lane = LANE[step.lane] ?? LANE.count;
  const extra = [];
  if (step.ledger) {
    extra.push(h('table', { class: 'ledger' }, h('tbody', {}, step.ledger.map(([k, v, why]) => h('tr', {}, h('td', {}, k), h('td', { class: 'num' }, typeof v === 'number' ? n(v) : v), h('td', { class: 'muted' }, why))))));
  }
  if (step.pulse) extra.push(h('div', { class: 'mini' }, h('div', { class: 'small muted' }, 'Distinct voices per hour, last 24 h'), sparkBars(step.pulse.map((b) => b.voices))));
  if (step.candidates?.length) {
    extra.push(h('table', { class: 'ledger' }, h('tbody', {}, step.candidates.map((c, j) => h('tr', {},
      h('td', {}, `${j + 1}. ${c.name}`), h('td', { class: 'num' }, c.score), h('td', { class: 'muted' }, c.why.join('; ')))))));
  }
  if (step.recommendation) extra.push(h('div', { class: 'proposal' }, h('span', { class: 'chip' }, `Proposes ${low(step.recommendation.kind)}`), ` ${step.recommendation.summary}`));
  if (step.draft) extra.push(h('blockquote', {}, step.draft));
  if (step.key === 'feedback' && step.counts) {
    const t = step.counts;
    extra.push(h('div', { class: 'verdict' },
      h('div', { class: 'v-yes', style: { flex: t.yes || 0.001 } }, t.yes ? `${t.yes} fixed` : ''),
      h('div', { class: 'v-partial', style: { flex: t.partial || 0.001 } }, t.partial ? `${t.partial} partly` : ''),
      h('div', { class: 'v-no', style: { flex: t.no || 0.001 } }, t.no ? `${t.no} not fixed` : '')));
  }
  return h('li', { class: `step ${step.waiting ? 'waiting' : ''}`, style: { '--lane': lane.color, '--i': i } },
    h('div', { class: 'step-lane' }, lane.label),
    h('div', { class: 'step-body' },
      h('div', { class: 'row between' }, h('strong', {}, step.title), h('span', { class: 'small muted' }, `${step.ms} ms`)),
      step.text ? h('p', {}, step.text) : null,
      ...extra));
}

function scenarioResult(out, ctx) {
  const p = out.params;
  const c = out.stats.case;
  const t = out.stats.touched;
  const handed = out.trace.find((x) => x.key === 'assign')?.account;
  const next = h('div', { class: 'next-card' },
    h('h3', {}, handed ? `Now ${handed.name} has to fix it` : 'What now'),
    h('ol', {},
      handed
        ? h('li', {}, `Open the Industry portal as ${handed.name} (@${handed.handle}) — the case is in its Inbox, and its Industry AI drafts the answer for a person to approve.`)
        : h('li', {}, 'Match it to an account on the Problems page, or run it again with an account chosen.'),
      h('li', {}, 'Approve or edit the answer. The people who reported it are notified.'),
      h('li', {}, 'Mark it fixed; the reporters say whether it really is; Supreme audits the answer and reviews the account.')),
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn violet sm', onclick: () => window.open(portalUrl(), '_blank', 'noopener') }, 'Open the Industry portal'),
      h('button', { class: 'btn sm', onclick: () => ctx.go('case', c.id) }, `Open case #${c.caseNo}`),
      h('button', { class: 'btn ghost sm', onclick: () => ctx.go('problems') }, 'Problems'),
      h('button', { class: 'btn ghost sm', onclick: () => ctx.go('data', 'days=1') }, 'Data')));
  const steps = h('ol', { class: `steps ${reduceMotion() ? '' : 'reveal'}` }, out.trace.map(stepRow));
  return h('div', { class: 'stack-lg' },
    h('div', { class: 'result-head' },
      h('div', {},
        h('div', { class: 'muted small' }, `${pretty(c.category)} · ${c.place}`),
        h('h2', {}, `Case #${c.caseNo} ${c.title}`),
        h('div', { class: 'row' }, statusTag(c.status), sevTag(c.severity), h('span', { class: 'chip' }, `${c.voices} independent voices`), h('span', { class: 'chip' }, `${low(c.confidence)} confidence`))),
      h('div', { class: 'row' },
        h('button', { class: 'btn sm', onclick: () => ctx.go('case', c.id) }, 'Open case'),
        h('button', { class: 'btn ghost sm', onclick: () => ctx.go('industries', `${c.category}:24h`) }, 'See the industry'))),
    next,
    voiceField({ reporters: p.reporters, repeats: p.repeats, bystanders: p.bystanders, likes: p.likes }),
    steps,
    panel('Everything this run touched', h('span', { class: 'muted small' }, `${out.stats.totalMs} ms end to end`),
      barList([
        ['People', t.people], ['Posts', t.posts], ['Likes (not counted)', t.likes, 'dim'], ['Reports', t.reports],
        ['Timeline entries, public', t.public_entries], ['Timeline entries, internal AI', t.internal_entries, 'violet'],
        ['AI recommendations', t.recommendations, 'violet'], ['Approved by a person', t.approved],
        ['Notifications to reporters', t.notifications], ['Community verdicts', t.feedback], ['Audit log entries', t.audit_entries],
      ])),
  );
}

/** The Industry portal for this server: same host, port 8081. */
export function portalUrl() {
  const { protocol, hostname, port } = window.location;
  if (/-\d+\./.test(hostname)) return `${protocol}//${hostname.replace(/-\d+\./, '-8081.')}/`;
  return `${protocol}//${hostname}:8081/`;
}

async function renderScenario(ctx, root) {
  const [cat, accounts] = await Promise.all([get('/admin/sim/catalog'), get('/admin/entities?status=VERIFIED')]);
  const state = {
    ...SCENARIO_DEFAULTS, templateId: cat.templates.find((t) => t.id === 'infra-drain')?.id ?? cat.templates[0].id,
    place: cat.places[7] ?? cat.places[0], autoApprove: true, ensureOrganisation: true, custom: false, text: '',
    handOff: true, assignTo: null,
  };
  const byIndustry = {};
  for (const t of cat.templates) (byIndustry[t.industry] ??= []).push(t);
  const example = h('div', { class: 'hint quote' });
  const showExample = () => { example.textContent = `“${(cat.templates.find((t) => t.id === state.templateId)?.example ?? '').replace('{place}', state.place)}”`; };
  const tpl = h('select', { onchange: (e) => { state.templateId = e.target.value; showExample(); drawAssign(); } },
    Object.entries(byIndustry).map(([ind, list]) => h('optgroup', { label: pretty(ind) }, list.map((t) => h('option', { value: t.id }, t.title)))));
  tpl.value = state.templateId;
  const place = h('select', { onchange: (e) => { state.place = e.target.value; showExample(); } }, cat.places.map((x) => h('option', { value: x }, x)));
  place.value = state.place;
  showExample();
  const custom = h('textarea', { placeholder: 'Write the post a citizen would write, e.g. "Water pipe burst near the school, road flooded, please help"', oninput: (e) => { state.text = e.target.value; } });
  // who should fix it: an account you pick, or let the simulation play the whole loop by itself
  const industryOf = () => (state.custom ? null : cat.templates.find((t) => t.id === state.templateId)?.industry);
  const assign = h('select', { onchange: (e) => { state.assignTo = e.target.value || null; } });
  const drawAssign = () => {
    const ind = industryOf();
    const list = accounts.items.filter((a) => !ind || a.industry === ind);
    // default to a real account in that sector, so "hand it over" has somewhere to go
    if (!list.some((a) => a.id === state.assignTo)) state.assignTo = list[0]?.id ?? null;
    clear(assign).append(h('option', { value: '' }, 'Not now — I’ll match it later'),
      ...list.map((a) => h('option', { value: a.id }, `${a.name} · @${a.handle}`)));
    assign.value = state.assignTo ?? '';
  };
  drawAssign();
  const modeHint = h('div', { class: 'hint' });
  const drawMode = () => {
    modeHint.textContent = state.handOff
      ? 'The problem is created, counted and handed to the account. Nothing else happens automatically — you answer it in the Industry portal.'
      : 'The whole loop runs by itself: the Industry AI proposes, a person approves, the account answers and works it, the community votes and Supreme reviews.';
  };
  const pickWrap = h('div', { class: 'field' }, h('label', {}, 'Problem'), tpl, example);
  const customWrap = h('div', { class: 'field', style: { display: 'none' } }, h('label', {}, 'What people post'), custom, h('div', { class: 'hint' }, 'Lens decides the industry, just as it would for a real post.'));
  const stage = h('div', { class: 'stage' });

  const run = async (btn) => {
    const body = { ...state, ...(state.custom ? { templateId: undefined } : { text: undefined }) };
    delete body.custom;
    if (!body.assignTo) delete body.assignTo;
    clear(stage).append(h('div', { class: 'stage-empty' }, h('div', { class: 'spinner' }), h('p', { class: 'muted' }, `Simulating ${state.reporters + state.bystanders} people…`)));
    const out = await act(btn, () => post('/admin/sim/scenario', body), 'Simulation finished');
    clear(stage).append(out ? scenarioResult(out, ctx) : h('div', { class: 'stage-empty' }, h('p', {}, 'The simulation did not run. Check the message above and try again.')));
    if (out) stage.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
  };

  const outcomeWrap = h('div', { class: 'field' }, h('label', {}, 'What happens after the work'),
    segmented([['fixed', 'Fixed'], ['partly', 'Partly fixed'], ['not_fixed', 'Claimed fixed, isn’t'], ['open', 'Left open']], state.outcome, (v) => { state.outcome = v; }, 'grid'));
  const form = h('div', { class: 'controls' },
    segmented([[false, 'Pick a problem'], [true, 'Describe your own']], false, (v) => {
      state.custom = v; pickWrap.style.display = v ? 'none' : ''; customWrap.style.display = v ? '' : 'none'; drawAssign();
    }),
    pickWrap, customWrap,
    h('div', { class: 'field' }, h('label', {}, 'Where'), place),
    slider('People who report it', 'reporters', state, 500),
    slider('Repeat reports by the same people', 'repeats', state, 200, 'Counted once per person'),
    slider('People who only post about it', 'bystanders', state, 300, 'Show up in the pulse, not on the case'),
    slider('Likes on those posts', 'likes', state, 2000, 'Never counted as evidence'),
    h('div', { class: 'field' }, h('label', {}, 'Who fixes it'), assign,
      segmented([[true, 'Hand it over, I’ll work it'], [false, 'Play the whole loop']], state.handOff, (v) => { state.handOff = v; drawMode(); outcomeWrap.style.display = v ? 'none' : ''; }, 'grid'),
      modeHint),
    outcomeWrap,
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { state.ensureOrganisation = e.target.checked; } }), 'Create an organisation if the industry has none'),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => { state.joinExisting = e.target.checked; } }), 'Join an open case at this place if there is one'),
    h('p', { class: 'hint' }, 'Simulated people and posts are tagged; “Remove simulated data” at the top clears them. Nothing is sent to connected AI.'),
    // always on screen, however short the window: the button sticks to the bottom of the panel
    h('div', { class: 'controls-run' }, h('button', { class: 'btn violet big', onclick: (e) => run(e.currentTarget) }, 'Create this problem')));
  drawMode();
  outcomeWrap.style.display = state.handOff ? 'none' : '';
  stage.append(h('div', { class: 'stage-empty' },
    h('h2', {}, 'Make a problem and hand it to an account'),
    h('p', { class: 'muted' }, 'Real people posting, real reports, counted once each. Choose who should fix it and NEXA does the rest of the pipeline exactly as it would in production — then you (or the account’s Industry AI) answer it in the Industry portal.'),
    h('button', { class: 'btn violet big', onclick: (e) => run(e.currentTarget) }, 'Create this problem')));
  clear(root).append(h('div', { class: 'sim' }, form, stage));
}

async function renderLoad(ctx, root) {
  const cat = await get('/admin/sim/catalog');
  const runs = await get('/admin/sim/runs');
  const state = { scale: 'city', days: 30 };
  const scaleCards = h('div', { class: 'scales', role: 'radiogroup' }, Object.entries(cat.scales).map(([k, v]) => {
    const b = h('button', { class: `scale ${k === state.scale ? 'on' : ''}`, role: 'radio', 'aria-checked': String(k === state.scale), onclick: () => {
      state.scale = k;
      for (const x of scaleCards.children) { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); }
    } },
    h('strong', {}, v.label), h('span', {}, `${n(v.users)} people`), h('span', {}, `${n(v.chatter)} everyday posts`), h('span', {}, `${n(v.incidents)} problems`), h('span', {}, `up to ${v.maxVoices} voices each`),
    v.note ? h('span', { class: 'small', style: { color: 'var(--warn)' } }, v.note) : null);
    return b;
  }));
  const out = h('div', { class: 'stack-lg' });

  const showRun = (r) => {
    const st = r.stats ?? {};
    // one bar, no step names: how far along, and how much has been written so far
    const [doneN, totalN] = String(st.incidentProgress ?? '0/1').split('/').map(Number);
    const share = st.phase === 'done' ? 1 : Math.max(0.02, Math.min(0.99, ({ people: 0.04, organisations: 0.07, chatter: 0.15, incidents: 0.2 + 0.6 * (doneN / (totalN || 1)), engagement: 0.84, 'ai-proposals': 0.9, benchmark: 0.95 })[st.phase] ?? 0.02));
    const secs = Object.values(st.timings ?? {}).reduce((a, b) => a + b, 0) / 1000;
    const progress = h('div', { class: 'stack' },
      h('div', { class: 'progress' }, h('div', { style: { width: `${Math.round(share * 100)}%` } })),
      h('div', { class: 'small muted' }, st.phase === 'done'
        ? `Finished in ${secs.toFixed(0)} s.`
        : r.status === 'FAILED' ? 'Stopped with an error.' : `Generating… ${Math.round(share * 100)}%${st.counts?.people ? ` · ${st.counts.people.toLocaleString()} people` : ''}${st.counts?.chatterPosts ? ` · ${st.counts.chatterPosts.toLocaleString()} posts` : ''}`));
    const parts = [panel(`${r.label}`, statusTag(r.status), progress, r.error ? h('p', { class: 'error' }, r.error) : null)];
    if (st.phase === 'done') {
      parts.push(panel('What was counted', null, h('table', { class: 'ledger' }, h('tbody', {}, st.ledger.map(([k, v, why]) => h('tr', {}, h('td', {}, k), h('td', { class: 'num' }, n(v)), h('td', { class: 'muted' }, why)))))));
      parts.push(h('div', { class: 'cc-split' },
        panel('Speed on this volume', h('span', { class: 'muted small' }, 'milliseconds'),
          barList(Object.entries(st.benchmark).map(([k, v]) => [k, v]), { unit: ' ms' }),
          h('p', { class: 'small muted' }, `Supreme read ${n(st.sweep.rows)} rows in one sweep (${n(st.sweep.rowsPerSecond)} a second), coverage ${pct(st.sweep.coverage)}.`)),
        panel('Industries after the run', null, h('table', { class: 'ledger' },
          h('thead', {}, h('tr', {}, ['Industry', 'Trend', 'Open', 'Supply gap', 'Recurring'].map((x) => h('th', {}, x)))),
          h('tbody', {}, st.industries.map((i) => h('tr', { class: 'clickable', onclick: () => ctx.go('industries', `${i.industry}:30d`) },
            h('td', {}, pretty(i.industry)), h('td', {}, low(i.trend).replace('_', ' ')), h('td', { class: 'num' }, i.openCases),
            h('td', {}, h('span', { class: `gap ${i.gap >= 0.75 ? 'hi' : i.gap >= 0.4 ? 'mid' : 'lo'}` }, `${i.gap} ${i.gapLabel}`)), h('td', { class: 'num' }, i.recurringPlaces))))))));
      parts.push(h('div', { class: 'row' },
        h('button', { class: 'btn sm', onclick: () => ctx.go('data', 'days=30') }, 'Explore the data'),
        h('button', { class: 'btn ghost sm', onclick: () => ctx.go('problems') }, 'See the problems and matching')));
    }
    clear(out).append(...parts);
  };

  const follow = async (id) => {
    for (;;) {
      if (!document.body.contains(out)) return;
      const r = await get(`/admin/sim/runs/${id}`);
      showRun(r);
      if (r.status !== 'RUNNING') { if (r.status === 'DONE') toast('Full-scale simulation finished'); return; }
      await new Promise((res) => setTimeout(res, 1200));
    }
  };

  const start = async (btn) => {
    const r = await act(btn, () => post('/admin/sim/load', state));
    if (r) follow(r.runId);
  };
  const clearAll = async (btn) => {
    if (!window.confirm('Remove every simulated person, post, report, case and organisation? Audit log entries stay.')) return;
    const r = await act(btn, () => del('/admin/sim'), 'Simulated data removed');
    if (r) ctx.go('simulator', `load:${Date.now()}`);
  };
  const days = h('select', { class: 'fit', onchange: (e) => { state.days = Number(e.target.value); } }, [7, 14, 30].map((d) => h('option', { value: d }, `${d} days of history`)));
  days.value = '30';

  clear(root).append(h('div', { class: 'stack-lg' },
    panel('Simulate a whole city', null,
      h('p', { class: 'muted' }, 'Generates people, organisations, everyday posts and problems over the chosen period, works the cases the way organisations would, then times every algorithm on that volume.'),
      scaleCards,
      h('div', { class: 'row' }, days, h('button', { class: 'btn violet', onclick: (e) => start(e.currentTarget) }, 'Start simulation'),
        null)),
    out,
    runs.items.length ? panel('Earlier runs', h('span', { class: 'muted small' }, `latest ${Math.min(10, runs.items.length)} of ${runs.items.length}`), h('div', { class: 'stack' }, runs.items.slice(0, 10).map((r) => h('button', { class: 'run-row', onclick: async () => showRun(await get(`/admin/sim/runs/${r.id}`)) },
      h('span', {}, r.kind === 'LOAD' ? `Full-scale, ${r.label.toLowerCase()}` : r.label), statusTag(r.status), h('span', { class: 'small muted' }, ago(r.created_at)))))) : null,
  ));
  if (runs.loading) follow(runs.loading);
}

export const commandViews = {
  command: { nav: 'Command center', icon: '◉', wide: true, render: renderCommand },
  simulator: {
    nav: 'Simulator', icon: '◈', wide: true,
    async render(ctx, arg, { bare = false } = {}) {
      const mode = String(arg ?? '').startsWith('load') ? 'load' : 'scenario';
      const body = h('div', {});
      const view = h('div', {},
        bare ? null : h('div', { class: 'head' }, h('h2', { class: 'grow' }, 'Simulator'),
          segmented([['scenario', 'One problem'], ['load', 'Full-scale city']], mode, (v) => ctx.go('simulator', v === 'load' ? 'load' : 'one'))),
        body);
      try {
        await (mode === 'load' ? renderLoad(ctx, body) : renderScenario(ctx, body));
      } catch (e) {
        clear(body).append(h('div', { class: 'empty' }, h('h2', {}, 'The simulator is not available'), h('p', {}, e.message)));
      }
      return view;
    },
  },
};
