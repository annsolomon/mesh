// The data explorer, shared by the Supreme console (everything, with filters) and the Industry portal (one account).
import { h, get, session, pretty } from './lib.js';
import { areaChart, barList } from './charts.js';

const n = (v) => (v == null ? '–' : typeof v === 'number' ? v.toLocaleString() : String(v));
const INDUSTRIES = ['INFRASTRUCTURE', 'TRANSPORT', 'TOURISM', 'ENVIRONMENT', 'SAFETY', 'EDUCATION', 'COMMERCE', 'HEALTH', 'GOVERNANCE'];
export const card = (title, aside, ...body) => h('section', { class: 'p-card' }, h('header', {}, h('h2', {}, title), aside ?? null), ...body);
export const tile = (label, value, onClick, tone = '') => h(onClick ? 'button' : 'div', { class: `p-tile ${tone}`, onclick: onClick }, h('div', { class: 'v' }, n(value)), h('div', { class: 'l' }, label));

/**
 * @param api       '/admin/data' or '/verified/data'
 * @param filters   { days, industry?, place? }
 * @param onFilter  (next filters) => void — re-render with new filters
 * @param global    true in the console: show the industry and place filters and the sector breakdown
 */
export async function dataView({ api, filters, onFilter, global = false }) {
  const q = new URLSearchParams({ days: String(filters.days ?? 7) });
  if (filters.industry) q.set('industry', filters.industry);
  if (filters.place) q.set('place', filters.place);
  const d = await get(`${api}?${q}`);
  const t = d.totals;
  const csv = (table) => h('button', { class: 'btn ghost sm', onclick: async () => {
    const res = await fetch(`/api/v1${api}?${q}&format=csv&table=${table}`, { headers: { authorization: `Bearer ${session.access}` } });
    const url = URL.createObjectURL(await res.blob());
    const link = h('a', { href: url, download: `nexa-${table}-${filters.days}d.csv` });
    document.body.append(link); link.click(); link.remove(); URL.revokeObjectURL(url);
  } }, `CSV · ${table}`);
  const seg = h('div', { class: 'seg' }, [1, 7, 30, 90].map((x) => h('button', { class: x === Number(filters.days) ? 'on' : '', onclick: () => onFilter({ ...filters, days: x }) }, x === 1 ? '24 h' : `${x} days`)));
  const controls = [seg];
  if (global) {
    const ind = h('select', { class: 'fit', onchange: (e) => onFilter({ ...filters, industry: e.target.value || undefined }) },
      h('option', { value: '' }, 'All sectors'), INDUSTRIES.map((i) => h('option', { value: i }, pretty(i))));
    ind.value = filters.industry ?? '';
    const place = h('input', { class: 'fit', placeholder: 'Place', value: filters.place ?? '', onchange: (e) => onFilter({ ...filters, place: e.target.value.trim() || undefined }) });
    controls.push(ind, place);
  }
  const sentTotal = (d.sentiment.negative + d.sentiment.neutral + d.sentiment.positive) || 1;
  const share = (k) => Math.round((d.sentiment[k] / sentTotal) * 100);
  const maxHour = Math.max(1, ...d.hourly.map((y) => y.posts));
  return {
    controls,
    body: h('div', {},
      h('div', { class: 'p-tiles' },
        tile('People heard', t.people), tile('Posts', t.posts), tile('Describing a problem', t.problem_posts),
        tile('Reports', t.reports), tile('Problems (cases)', t.cases), tile(global ? 'Tags to accounts' : 'Tags to you', t.tags)),
      h('div', { class: 'p-cols' },
        card('People heard per day', csv('daily'), areaChart(d.daily.map((x) => ({ x: x.day, y: x.people })), { label: 'People per day' }),
          h('div', { class: 'small muted' }, `${n(t.reports)} reports from ${n(t.reporters)} people · ${n(t.mesh_posts)} posts over the phone-to-phone mesh · ${n(t.survey_answers)} survey answers · ${n(t.likes_not_counted)} likes (never counted)`)),
        card('How people feel and what they want', null,
          h('div', { class: 'p-sent' },
            h('div', { class: 'neg', style: { flex: String(d.sentiment.negative || 0.001) } }, d.sentiment.negative ? `${share('negative')}% negative` : ''),
            h('div', { class: 'neu', style: { flex: String(d.sentiment.neutral || 0.001) } }, d.sentiment.neutral ? `${share('neutral')}% neutral` : ''),
            h('div', { class: 'pos', style: { flex: String(d.sentiment.positive || 0.001) } }, d.sentiment.positive ? `${share('positive')}% positive` : '')),
          h('h3', {}, 'Intent'), barList(d.byIntent.map((x) => [pretty(x.intent), x.posts])),
          h('h3', {}, 'Severity'), barList(d.bySeverity.map((x) => [pretty(x.severity), x.posts])))),
      global && !filters.industry ? card('Sectors', csv('byIndustry'), h('table', { class: 'ledger' },
        h('thead', {}, h('tr', {}, ['Sector', 'People', 'Posts', 'About a problem'].map((x) => h('th', {}, x)))),
        h('tbody', {}, d.byIndustry.map((r) => h('tr', { class: 'clickable', onclick: () => onFilter({ ...filters, industry: r.industry }) },
          h('td', {}, pretty(r.industry)), h('td', { class: 'num' }, r.people), h('td', { class: 'num' }, r.posts), h('td', { class: 'num' }, r.problem_posts)))))) : null,
      h('div', { class: 'p-cols' },
        card('Places', csv('byPlace'), d.byPlace.length ? h('table', { class: 'ledger' },
          h('thead', {}, h('tr', {}, ['Place', 'People', 'Posts', 'About a problem', 'Open cases'].map((x) => h('th', {}, x)))),
          h('tbody', {}, d.byPlace.map((p) => h('tr', global ? { class: 'clickable', onclick: () => onFilter({ ...filters, place: p.place }) } : {},
            h('td', {}, p.place), h('td', { class: 'num' }, p.people), h('td', { class: 'num' }, p.posts), h('td', { class: 'num' }, p.problem_posts), h('td', { class: 'num' }, p.open_cases))))) : h('p', { class: 'muted' }, 'No places yet.')),
        card('Words people use', csv('keywords'), d.keywords.length ? h('div', { class: 'p-words' }, d.keywords.map((k, i) => h('span', { style: { fontSize: `${Math.max(12, 22 - i * 0.4)}px` }, title: `${k.posts} posts` }, k.word))) : h('p', { class: 'muted' }, 'Nothing yet.'))),
      card('Time of day', csv('hourly'), h('div', { class: 'p-hours' }, d.hourly.map((x) => h('div', { title: `${x.hour}:00 — ${x.posts} posts` },
        h('i', { style: { height: `${(x.posts / maxHour) * 100}%` } }), h('span', {}, x.hour % 6 === 0 ? String(x.hour) : ''))))),
      h('p', { class: 'small muted' }, 'Aggregates only: nobody can be identified from these numbers or the CSV files.')),
  };
}
