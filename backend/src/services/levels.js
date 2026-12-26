// The AI levels. Every Graph API permission decision reads from here.
//
//   SUPREME   (user-facing: "Supreme")      the whole system. Tracks every public post, matches problems to
//             accounts, reviews every account's progress report, sends each account a brief, and audits
//             every public response. Sweeps every record an AI may see (sweep:read).
//   AGENT     (user-facing: "Industry AI")  one per verified account — a company, NGO, government office or
//             public representative. Handles that account's cases, the posts that tag it and the posts
//             related to its field and area; drafts replies; runs surveys; reports progress to Supreme.
//   INDUSTRY  (user-facing: "Sector desk")  an optional Supreme helper that watches one whole sector across
//             every account in it (admin-created). Internal name kept for compatibility.
//
// Rules that hold at every level (enforced server-side, not by convention):
//   · AI recommends, a human approves, then the system executes.
//   · No reporter identities, emails, password hashes, device ids or keys — ever.
//   · Private data never reaches an AI.
import { INDUSTRIES } from '../intelligence/lens.js';

export { INDUSTRIES };
export const KINDS = ['SUPREME', 'INDUSTRY', 'AGENT'];

const CORE_SCOPES = ['cases:read', 'signals:read', 'insights:read', 'analysis:write', 'recommendations:write', 'webhooks:manage'];
export const AGENT_SCOPES = [...CORE_SCOPES, 'mentions:read', 'surveys:write', 'reports:write'];
export const INDUSTRY_SCOPES = [...CORE_SCOPES, 'posts:read', 'entities:read', 'intelligence:read'];
export const SUPREME_SCOPES = [...INDUSTRY_SCOPES, 'system:read', 'audit:read', 'sweep:read', 'reports:review', 'briefs:write', 'audits:read'];
export const SCOPES_BY_KIND = { AGENT: AGENT_SCOPES, INDUSTRY: INDUSTRY_SCOPES, SUPREME: SUPREME_SCOPES };

// What each level may propose. Anything that moves a case between organisations is admin-approved.
export const CASE_KINDS = ['RESPONSE', 'ACTION', 'STATUS_CHANGE', 'NOTE'];
export const AGENT_KINDS = [...CASE_KINDS, 'REPLY', 'SURVEY'];
export const INDUSTRY_KINDS = ['NOTE', 'ROUTE'];
export const SUPREME_KINDS = [...CASE_KINDS, 'ROUTE', 'REOPEN'];
export const REC_KINDS_BY_KIND = { AGENT: AGENT_KINDS, INDUSTRY: INDUSTRY_KINDS, SUPREME: SUPREME_KINDS };

export const LEVELS = {
  SUPREME: {
    level: 1, label: 'Supreme',
    sees: 'Everything an AI may see: every public post, signal, case, internal timeline entry, recommendation, survey result, progress report, account and audit entry — walkable end to end through /sweep.',
    algorithms: 'Matches problems to accounts, reviews every progress report, sends every account a brief, audits every public response, and runs the sector algorithms for every sector.',
  },
  INDUSTRY: {
    level: 1, label: 'Sector desk',
    sees: 'One whole sector for Supreme: its cases and signals across every account, related public posts and the verified accounts in it.',
    algorithms: 'Velocity/trend, hot places, demand vs supply gap, recurring places, similar open cases, cross-sector co-occurrence, routing match — plus platform-wide aggregates.',
  },
  AGENT: {
    level: 2, label: 'Industry AI',
    sees: 'Its own account: cases routed to it, posts that tag it, public posts in its field and area, its surveys and their results, its Supreme briefs and audit findings.',
    algorithms: 'Its field\'s trend and hot places, pulse and responsiveness for its own account; drafts replies and responses, runs surveys, reports progress to Supreme.',
  },
};

/** The access view for an authenticated Graph request (req.agent). */
export function viewFor(agent) {
  const { kind } = agent;
  return {
    kind,
    isSupreme: kind === 'SUPREME',
    isIndustry: kind === 'INDUSTRY',
    isAgent: kind === 'AGENT',
    // case filters: null = unrestricted
    caseEntityId: kind === 'AGENT' ? agent.entityId : null,
    caseCategory: kind === 'INDUSTRY' ? agent.industry : null,
    // signals / posts / pulse follow the industry for both lower levels
    industry: kind === 'SUPREME' ? null : agent.industry,
    recKinds: REC_KINDS_BY_KIND[kind],
    actorType: kind,          // case_events.actor_type and recommendations.source use the same names
  };
}

export function describeLevel(agent, entity = null) {
  const d = LEVELS[agent.kind];
  return {
    kind: agent.kind, level: d.level, label: d.label,
    industry: agent.kind === 'SUPREME' ? null : agent.industry,
    entity, sees: d.sees, algorithms: d.algorithms, canPropose: REC_KINDS_BY_KIND[agent.kind],
  };
}
