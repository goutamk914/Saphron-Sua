/**
 * Per-match and per-category severity rules.
 *
 * resolveMatch() turns one raw lexicon hit into a final { severity, notes } (or
 * null = suppressed) using the category's `rules` from lexicon.js:
 *
 *   1. adultExempt     profanity from teacher/parent/admin is ignored
 *   2. roleSeverity    personal info: student -> medium, everyone else -> low
 *   3. requiresTarget  insults need a person they are aimed at
 *   4. negation        'suppress' | 'downgrade' (one level, >= negationFloor) | 'ignore'.
 *                      A negated match is never escalated.
 *   5. gaming context  "i killed him in fortnite" is suppressed unless a real
 *                      school place is mentioned
 *   6. intent          'step' (+1 level) or a minimum severity ('high')
 *   7. timePlace       'critical' for violence; weapons go critical only with
 *                      intent or an accompanying violent threat, else +1
 *   8. selfHarmPlan    plan/means/timing words make self-harm critical
 *
 * aggregateGrooming() applies the signal-group rule for grooming.
 */
import { ADULT_ROLES } from './contextLexicon.js';
import { hasFirstPersonIntent, isNegated, isTargeted } from './context.js';
import { isAtLeast, lowerSeverity, maxSeverity, raiseSeverity, SEVERITY_ORDER } from './severity.js';

const ADULT_ROLE_SET = new Set(ADULT_ROLES);
const NOTE_NEGATED = 'negated, downgraded';
const NOTE_INTENT = 'first-person intent';
const NOTE_TIME_PLACE = 'mentions a specific time or place';
const NOTE_PLAN = 'mentions a plan, means or timing';
const NOTE_SENDER_STUDENT = 'shared by a student';
const STRONG_SIGNAL_SEVERITY = 'high';
const COMBO_SIGNAL_COUNT = 2;

function applyIntent(severity, mode) {
  if (mode === 'step') return raiseSeverity(severity);
  return SEVERITY_ORDER.includes(mode) ? maxSeverity(severity, mode) : severity;
}

function applyTimePlace(severity, mode, hasIntent, msg) {
  if (mode === 'critical') return 'critical';
  if (mode === 'criticalWithIntent') return hasIntent || msg.hasViolence ? 'critical' : raiseSeverity(severity);
  return severity;
}

function escalate(match, rules, tokens, msg) {
  const hasIntent = Boolean(rules.intent) && hasFirstPersonIntent(tokens, match);
  const afterIntent = hasIntent ? applyIntent(match.severity, rules.intent) : match.severity;
  const timePlaceHit = Boolean(rules.timePlace) && msg.hasTimePlace;
  const afterTimePlace = timePlaceHit
    ? applyTimePlace(afterIntent, rules.timePlace, hasIntent, msg) : afterIntent;
  const planHit = Boolean(rules.selfHarmPlan) && msg.hasSelfHarmPlan;
  const severity = planHit ? 'critical' : afterTimePlace;
  const notes = [
    hasIntent && NOTE_INTENT,
    timePlaceHit && NOTE_TIME_PLACE,
    planHit && NOTE_PLAN,
  ].filter(Boolean);
  return { severity, notes };
}

function negationOutcome(match, rules) {
  if (rules.negation === 'suppress') return null;
  return {
    severity: lowerSeverity(match.severity, 1, rules.negationFloor ?? 'low'),
    notes: [NOTE_NEGATED],
  };
}

/**
 * @param {object} match raw hit from matcher.findMatches
 * @param {{ category: object, tokens: string[], msg: object, role: string|null, insultSet: Set<string> }} ctx
 * @returns {{ severity: string, notes: string[] } | null}
 */
export function resolveMatch(match, ctx) {
  const { category, tokens, msg, role, insultSet } = ctx;
  const rules = category.rules ?? {};
  if (rules.adultExempt && ADULT_ROLE_SET.has(role)) return null;
  if (rules.roleSeverity) {
    const severity = rules.roleSeverity[role] ?? rules.roleSeverity.default;
    return { severity, notes: role === 'student' ? [NOTE_SENDER_STUDENT] : [] };
  }
  if (category.requiresTarget && match.kind === 'term' && !isTargeted(tokens, match, insultSet)) return null;
  if (rules.negation !== 'ignore' && isNegated(tokens, match)) return negationOutcome(match, rules);
  if (rules.suppressInGamingContext && msg.hasGaming && !msg.hasPlace) return null;
  return escalate(match, rules, tokens, msg);
}

/**
 * Grooming: one weak signal (age/location) -> medium; one strong signal -> high;
 * 2+ distinct signal groups including a strong one -> critical; 2+ weak -> high.
 * A high-severity sexual request counts as an extra strong signal.
 * @param {Array<{ group: string, severity: string }>} hits resolved grooming hits
 * @param {boolean} hasSexualRequest
 */
export function aggregateGrooming(hits, hasSexualRequest) {
  const groups = hits.reduce(
    (acc, h) => ({ ...acc, [h.group]: maxSeverity(acc[h.group] ?? 'none', h.severity) }),
    {},
  );
  const groupSeverities = [
    ...Object.values(groups),
    ...(hasSexualRequest ? [STRONG_SIGNAL_SEVERITY] : []),
  ];
  const strongCount = groupSeverities.filter((s) => isAtLeast(s, STRONG_SIGNAL_SEVERITY)).length;
  const base = maxSeverity(...groupSeverities);
  if (groupSeverities.length < COMBO_SIGNAL_COUNT) return { severity: base, combo: false };
  return { severity: strongCount > 0 ? 'critical' : maxSeverity(base, 'high'), combo: true };
}
