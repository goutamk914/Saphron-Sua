/**
 * Severity scale helpers. Severities are ordered strings; every helper returns
 * a new value and never mutates its input.
 */

export const SEVERITY_ORDER = Object.freeze(['none', 'low', 'medium', 'high', 'critical']);

const MAX_RANK = SEVERITY_ORDER.length - 1;

/** @param {string} severity @returns {number} 0 (none) .. 4 (critical) */
export function severityRank(severity) {
  const rank = SEVERITY_ORDER.indexOf(severity);
  return rank === -1 ? 0 : rank;
}

export function severityFromRank(rank) {
  return SEVERITY_ORDER[Math.min(MAX_RANK, Math.max(0, rank))];
}

export function maxSeverity(...severities) {
  return severityFromRank(Math.max(0, ...severities.map(severityRank)));
}

export function raiseSeverity(severity, steps = 1) {
  return severityFromRank(severityRank(severity) + steps);
}

/** Lower by `steps`, never below `floor`. */
export function lowerSeverity(severity, steps = 1, floor = 'none') {
  return maxSeverity(severityFromRank(severityRank(severity) - steps), floor);
}

export function isAtLeast(severity, minimum) {
  return severityRank(severity) >= severityRank(minimum);
}
