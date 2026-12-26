// Server-owned case lifecycle. Clients (apps, panels, agents) can only request transitions.
export const CASE_STATUSES = [
  'DETECTED', 'VERIFYING', 'ROUTED', 'ACKNOWLEDGED', 'IN_PROGRESS', 'BLOCKED', 'ACTION_TAKEN',
  'MONITORING', 'RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED', 'REOPENED', 'CLOSED',
];

export const TRANSITIONS = {
  DETECTED: ['VERIFYING', 'ROUTED', 'CLOSED'],
  VERIFYING: ['ROUTED', 'CLOSED'],
  ROUTED: ['ACKNOWLEDGED', 'VERIFYING'],
  ACKNOWLEDGED: ['IN_PROGRESS', 'BLOCKED'],
  IN_PROGRESS: ['ACTION_TAKEN', 'BLOCKED'],
  BLOCKED: ['IN_PROGRESS'],
  ACTION_TAKEN: ['MONITORING', 'RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED'],
  MONITORING: ['RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED'],
  RESOLVED: ['CLOSED', 'REOPENED'],
  PARTIALLY_RESOLVED: ['IN_PROGRESS', 'REOPENED', 'CLOSED'],
  UNRESOLVED: ['REOPENED', 'CLOSED'],
  REOPENED: ['ROUTED', 'IN_PROGRESS'],
  CLOSED: ['REOPENED'],
};

// What a verified entity operator may move a case into (only for cases routed to them).
const ENTITY_ALLOWED = new Set(['ACKNOWLEDGED', 'IN_PROGRESS', 'BLOCKED', 'ACTION_TAKEN', 'MONITORING', 'RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED']);

export const OUTCOME_STATUSES = new Set(['RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED']);
export const OPEN_STATUSES = CASE_STATUSES.filter((s) => !['RESOLVED', 'CLOSED'].includes(s));

export function canTransition(from, to) {
  return (TRANSITIONS[from] ?? []).includes(to);
}

/** Returns null when allowed, otherwise a human-readable reason. */
export function transitionDenied({ from, to, actorRole, isRoutedEntity }) {
  if (!CASE_STATUSES.includes(to)) return `Unknown status ${to}`;
  // an admin may close any open case (duplicates, spam, test data); it can always be reopened
  if (actorRole === 'ADMIN' && to === 'CLOSED' && from !== 'CLOSED') return null;
  if (!canTransition(from, to)) return `A case can't move from ${from} to ${to}`;
  if (actorRole === 'ADMIN') return null;
  if (actorRole === 'VERIFIED' && isRoutedEntity && ENTITY_ALLOWED.has(to)) return null;
  return 'Only the routed organisation or an admin can make this change';
}
