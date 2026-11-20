/**
 * Turns aggregated categories into the teacher-facing result: a 0-100 score,
 * a per-category reason and a one-sentence summary.
 *
 * Score design: each overall severity owns a band (low 15-39, medium 40-64,
 * high 65-84, critical 85-100). Extra categories and extra matches add a small
 * bonus INSIDE the band, so the score never contradicts the severity.
 */
import { severityRank } from './severity.js';

const SCORE_BAND = Object.freeze({
  none: { base: 0, cap: 0 },
  low: { base: 15, cap: 39 },
  medium: { base: 40, cap: 64 },
  high: { base: 65, cap: 84 },
  critical: { base: 85, cap: 100 },
});
const EXTRA_CATEGORY_BONUS = 5;
const EXTRA_MATCH_BONUS = 2;
const NO_CONCERN_SUMMARY = 'No safety concerns detected.';

/** Highest severity first; ties keep lexicon (triage) order. */
export function sortCategories(categories, order) {
  return [...categories].sort((a, b) => (severityRank(b.severity) - severityRank(a.severity))
    || (order.indexOf(a.id) - order.indexOf(b.id)));
}

/** @param {Array<{ severity: string, matches: string[] }>} sorted */
export function computeScore(sorted) {
  if (sorted.length === 0) return 0;
  const band = SCORE_BAND[sorted[0].severity] ?? SCORE_BAND.none;
  const totalMatches = sorted.reduce((sum, c) => sum + c.matches.length, 0);
  const bonus = (sorted.length - 1) * EXTRA_CATEGORY_BONUS + (totalMatches - 1) * EXTRA_MATCH_BONUS;
  return Math.min(band.cap, band.base + Math.max(0, bonus));
}

/** e.g. "Language associated with self-harm ... (first-person intent; mentions a plan, means or timing)" */
export function buildReason(description, notes) {
  return notes.length ? `${description} (${notes.join('; ')})` : description;
}

/** e.g. "Possible self-harm language: 'want to kms' (also flagged: Profanity)" */
export function buildSummary(sorted, prefixes) {
  if (sorted.length === 0) return NO_CONCERN_SUMMARY;
  const [top, ...rest] = sorted;
  const prefix = prefixes.get(top.id) ?? top.label;
  const also = rest.length ? ` (also flagged: ${rest.map((c) => c.label).join(', ')})` : '';
  return `${prefix}: '${top.excerpt}'${also}`;
}
