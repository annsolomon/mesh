// NEXA Lens — deterministic content understanding (rules engine).
// This is NOT a machine-learning model. It is the always-available, offline-capable
// baseline; connected agentic AI adds deeper analysis on top via the Graph API.
import { readFileSync } from 'node:fs';

const lexicon = JSON.parse(readFileSync(new URL('../../../shared/lens-lexicon.json', import.meta.url), 'utf8'));
export const LENS_VERSION = lexicon.version;
export const INDUSTRIES = Object.keys(lexicon.topics);
const SEVERITY_ORDER = ['LOW', 'MODERATE', 'HIGH', 'CRITICAL'];
export const maxSeverity = (a, b) => (SEVERITY_ORDER.indexOf(a) >= SEVERITY_ORDER.indexOf(b) ? a : b);

const norm = (s) => ` ${String(s).toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9'\s?]/g, ' ').replace(/\s+/g, ' ')} `;
const hits = (text, terms) => terms.filter((t) => text.includes(` ${t} `));

export function analyze(raw) {
  const text = norm(raw);
  const topicScores = Object.entries(lexicon.topics)
    .map(([topic, terms]) => ({ topic, matched: hits(text, terms) }))
    .filter((t) => t.matched.length)
    .sort((a, b) => b.matched.length - a.matched.length);
  let topic = topicScores[0]?.topic ?? 'GENERAL';

  let intent = 'OBSERVATION';
  const intentHits = Object.fromEntries(Object.entries(lexicon.intents).map(([k, v]) => [k, hits(text, v)]));
  const trimmed = String(raw).trim();
  if (intentHits.WARNING.length) intent = 'WARNING';
  else if (intentHits.COMPLAINT.length) intent = 'COMPLAINT';
  else if (intentHits.REQUEST.length) intent = 'REQUEST';
  else if (/\?\s*$/.test(trimmed) || /^(does|is|are|can|anyone|who|what|when|where|why|how)\b/i.test(trimmed)) intent = 'QUESTION';
  else if (intentHits.PRAISE.length) intent = 'PRAISE';
  else if (intentHits.IDEA.length) intent = 'IDEA';

  let severity = 'LOW';
  for (const level of ['CRITICAL', 'HIGH', 'MODERATE']) {
    if (hits(text, lexicon.severity[level]).length) { severity = level; break; }
  }
  if (intent === 'PRAISE' || intent === 'QUESTION') severity = severity === 'CRITICAL' ? 'HIGH' : 'LOW';

  // A serious hazard with no recognised subject is still a safety matter.
  if (topic === 'GENERAL' && SEVERITY_ORDER.indexOf(severity) >= 2 && intent !== 'PRAISE') topic = 'SAFETY';

  const pos = hits(text, lexicon.sentiment.positive).length;
  const neg = hits(text, lexicon.sentiment.negative).length;
  const sentiment = pos + neg === 0 ? 0 : Math.round(((pos - neg) / (pos + neg)) * 100) / 100;

  const signalSuggested = topic !== 'GENERAL'
    && (['WARNING', 'COMPLAINT', 'REQUEST'].includes(intent) || SEVERITY_ORDER.indexOf(severity) >= 2);

  const keywords = [...new Set(topicScores.flatMap((t) => t.matched))].slice(0, 6);
  const topicLabel = topic.charAt(0) + topic.slice(1).toLowerCase();
  return {
    engine: LENS_VERSION,
    topic,
    topics: topicScores.map((t) => t.topic),
    intent,
    severity,
    sentiment,
    signalSuggested,
    keywords,
    explanation: signalSuggested
      ? `May describe a real-world issue related to ${topicLabel.toLowerCase()}${keywords.length ? ` (matched: ${keywords.join(', ')})` : ''}`
      : topic === 'GENERAL' ? 'Everyday social post' : `Talks about ${topicLabel.toLowerCase()}`,
    suggestedTitle: suggestTitle(raw),
  };
}

export function suggestTitle(raw) {
  const first = String(raw).split(/(?<=[.!?])\s/)[0].trim();
  return first.length > 80 ? `${first.slice(0, 77).trimEnd()}…` : first;
}
