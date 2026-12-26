// Supreme console pages: Problems (matching), Data (collection explorer), Simulate (live · add a problem · full scale).
import { h, clear, get, post, del, act, toast, pretty, pct, ago } from './lib.js';
import { dataView, card, tile } from './dataview.js';
import { commandViews } from './command.js';
import { liveViews } from './live.js';

const INDUSTRIES = ['INFRASTRUCTURE', 'TRANSPORT', 'TOURISM', 'ENVIRONMENT', 'SAFETY', 'EDUCATION', 'COMMERCE', 'HEALTH', 'GOVERNANCE'];
const KIND = { COMPANY: 'Company', NGO: 'NGO', GOVERNMENT: 'Government office', REPRESENTATIVE: 'Representative', ORGANIZATION: 'Organisation' };
const head = (title, sub, ...right) => h('div', { class: 'head' }, h('div', { class: 'grow' }, h('h2', {}, title), sub ? h('div', { class: 'sub' }, sub) : null), ...right);
const parse = (arg) => Object.fromEntries(new URLSearchParams(arg ?? ''));
const enc = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== '')).toString();

async function problems(ctx, arg) {
  const f = { status: 'all', ...parse(arg) };
  const d = await get(`/admin/matching?${enc(f)}`);
  const k = d.kpi;
  const go = (next) => ctx.go('problems', enc({ ...f, ...next }));
  const ind = h('select', { class: 'fit', onchange: (e) => go({ industry: e.target.value || undefined }) },
    h('option', { value: '' }, 'All sectors'), INDUSTRIES.map((i) => h('option', { value: i }, pretty(i))));
  ind.value = f.industry ?? '';
  const seg = h('div', { class: 'seg' }, [['all', 'All open'], ['unmatched', 'Unmatched'], ['matched', 'Matched']].map(([v, l]) =>
    h('button', { class: f.status === v ? 'on' : '', onclick: () => go({ status: v }) }, l)));

  const closeBtn = (p) => h('button', { class: 'linkish pm-close', title: 'Close as duplicate, spam or test', onclick: (e) => {
    if (!window.confirm(`Close case #${p.caseNo}? It can be reopened later.`)) return;
    act(e.currentTarget, () => post(`/admin/cases/${p.id}/status`, { to: 'CLOSED', message: 'Closed from Problems' }), 'Closed').then((o) => o && ctx.go('problems', arg));
  } }, 'Close');
  const row = (p) => h('div', { class: `pm-row ${p.matched ? '' : 'open'}` },
    h('div', { class: 'pm-main' },
      h('button', { class: 'pm-title', onclick: () => ctx.go('case', p.id) }, `#${p.caseNo} ${p.title}`),
      h('div', { class: 'small muted' }, `${pretty(p.industry)} · ${p.place || 'no place'} · ${p.voices} ${p.voices === 1 ? 'person' : 'people'} · open ${p.ageHours} h · ${pretty(p.severity)}`),
      p.proposals.length ? h('div', { class: 'small' }, `AI proposed: ${p.proposals.map((x) => x.summary).join('; ')} `, h('button', { class: 'linkish', onclick: () => ctx.go('recommendations') }, 'review')) : null),
    p.matched
      ? h('div', { class: 'pm-side' }, closeBtn(p),
        h('div', {}, h('strong', {}, p.account.name), h('span', { class: 'muted small' }, ` · ${KIND[p.account.kind] ?? ''}`)),
        h('div', { class: 'small muted' }, `matched in ${p.hoursToMatch ?? '–'} h · ${p.hoursToAnswer != null ? `answered in ${p.hoursToAnswer} h` : 'not answered yet'}`))
      : h('div', { class: 'pm-side' }, closeBtn(p),
        p.unserved ? h('div', { class: 'chip danger' }, `No ${pretty(p.industry).toLowerCase()} account exists`)
          : p.candidates.length ? p.candidates.map((c, i) => h('div', { class: 'pm-cand' },
            h('div', { class: 'grow' }, h('strong', {}, `${i + 1}. ${c.name}`), h('div', { class: 'small muted' }, c.why.join(' · '))),
            h('span', { class: 'pm-score' }, c.score),
            h('button', { class: 'btn sm', onclick: (e) => act(e.currentTarget, () => post(`/admin/cases/${p.id}/route`, { entityId: c.entityId, note: 'matched from Problems' }), `Matched to ${c.name}`).then((o) => o && ctx.go('problems', arg)) }, 'Match')))
            : h('div', { class: 'chip warn' }, 'Every account in this sector is at capacity')));

  return h('div', {},
    head('Problems', 'Every open problem and the account it is matched to. Unmatched ones show the best candidates and why.', ind, seg),
    h('div', { class: 'section' },
      h('div', { class: 'p-tiles' },
        tile('Open problems', k.open), tile('Matched', `${Math.round(k.matchedShare * 100)}%`), tile('Median hours to match', k.median_hours_to_match ?? '–'),
        tile('Median hours to first answer', k.median_hours_to_answer ?? '–'), tile('AI match proposals approved', k.proposals.approved), tile('Waiting for a person', k.proposals.pending, () => ctx.go('recommendations'), k.proposals.pending ? 'warn' : '')),
      d.unserved.length ? h('div', { class: 'callout' }, h('strong', {}, 'Unserved: '), d.unserved.map((u) => `${pretty(u.industry)} (${u.openProblems} open, no account)`).join(' · '), ' — invite or verify an account under Organisations.') : null,
      d.problems.length ? h('div', { class: 'pm-list' }, d.problems.map(row)) : h('div', { class: 'empty' }, 'No open problems.')));
}

async function data(ctx, arg) {
  const f = { days: 7, ...parse(arg) };
  const v = await dataView({ api: '/admin/data', filters: f, global: true, onFilter: (next) => ctx.go('data', enc(next)) });
  const chips = [f.industry ? pretty(f.industry) : null, f.place].filter(Boolean);
  return h('div', {},
    head('Data', chips.length ? `Filtered: ${chips.join(' · ')}` : 'Everything collected across NEXA, counted once per person.', ...v.controls,
      chips.length ? h('button', { class: 'btn ghost sm', onclick: () => ctx.go('data', enc({ days: f.days })) }, 'Clear filters') : null),
    h('div', { class: 'section' }, v.body));
}

async function simulate(ctx, arg) {
  const tab = ['live', 'problem', 'city'].includes(arg) ? arg : 'problem';
  const tabs = h('div', { class: 'seg' }, [['problem', 'Make a problem'], ['live', 'Live city'], ['city', 'Full-scale data']].map(([k, l]) =>
    h('button', { class: k === tab ? 'on' : '', onclick: () => ctx.go('simulate', k) }, l)));
  const remove = h('button', { class: 'btn danger sm', onclick: async (e) => {
    if (!window.confirm('Remove every simulated person, post, report, case and account? Real data and the audit log stay.')) return;
    const r = await act(e.currentTarget, () => del('/admin/sim'), 'Simulated data removed');
    if (r) ctx.go('simulate', tab);
  } }, 'Remove simulated data');
  // the inner pages navigate to 'simulator' / 'live'; keep them inside this page
  const inner = {
    ...ctx,
    go: (key, a) => {
      if (key === 'simulator') return ctx.go('simulate', String(a ?? '').startsWith('load') ? 'city' : 'problem');
      if (key === 'live') return ctx.go('simulate', 'live');
      return ctx.go(key, a);
    },
  };
  let body;
  if (tab === 'live') body = await liveViews.live.render(inner);
  else body = await commandViews.simulator.render(inner, tab === 'city' ? 'load' : 'one', { bare: true });
  return h('div', { class: 'simulate' },
    head('Simulate', tab === 'problem' ? 'Create a real problem and hand it to an account to fix.'
      : tab === 'live' ? 'A demo city that keeps producing problems so you can watch the whole loop run.'
        : 'Fill NEXA with a realistic data set to see how it behaves at scale.', tabs, remove),
    h('div', { class: `sim-body ${tab}` }, body));
}

export const supremeViews = {
  problems: { nav: 'Problems', icon: '◆', wide: true, render: problems },
  data: { nav: 'Data', icon: '▥', wide: true, render: data },
  simulate: { nav: 'Simulate', icon: '▶', wide: true, render: simulate },
};

export { ago, pct, toast, clear, card };
