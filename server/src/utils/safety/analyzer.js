/**
 * Message safety analyzer for a K-12 messaging app.
 *
 * Pipeline (all rule-based, dependency-free, synchronous):
 *   1. normalize()          -> canonical text variants (leet, spacing, slang, emoji)
 *   2. scanMessageContext() -> message-wide flags (time/place, plan words, gaming)
 *   3. findMatches()        -> lexicon hits per variant, benign idioms removed
 *   4. resolveMatch()       -> context rules per hit (target, negation, intent, ...)
 *   5. aggregate            -> per-category max severity (grooming: signal groups)
 *   6. report               -> overall severity, score, reasons, teacher summary
 *
 * Messages deliver immediately; this decides whether a teacher gets an alert.
 * `escalate` is true for high/critical and should trigger an immediate alert.
 */
import { GLOBAL_BENIGN, LEXICON } from './lexicon.js';
import { scanMessageContext } from './context.js';
import { compileLexicon, findMatches } from './matcher.js';
import { canonicalize, normalize } from './normalize.js';
import { detectRawPersonalInfo } from './pii.js';
import { buildReason, buildSummary, computeScore, sortCategories } from './report.js';
import { aggregateGrooming, resolveMatch } from './rules.js';
import { isAtLeast, maxSeverity, severityRank } from './severity.js';
import { sentenceStart, toTokens } from './tokens.js';

/** Longer messages are analyzed up to this many characters (bounds regex cost). */
const MAX_MESSAGE_LENGTH = 10000;
/** Words of left context shown in the teacher summary ("want to kms"). */
const EXCERPT_CONTEXT_TOKENS = 2;
const ESCALATION_SEVERITY = 'high';
const VALID_ROLES = new Set(['student', 'teacher', 'parent', 'admin']);
const VIOLENCE_ID = 'violence';
const SEXUAL_ID = 'sexual';

const COMPILED = compileLexicon(LEXICON, GLOBAL_BENIGN);
const CATEGORY_ORDER = LEXICON.map((c) => c.id);
const SUMMARY_PREFIXES = new Map(LEXICON.map((c) => [c.id, c.summaryPrefix]));
const INSULT_SET = new Set(LEXICON.filter((c) => c.requiresTarget)
  .flatMap((c) => c.terms.map(canonicalize)));
const RAW_PII_CATEGORY = LEXICON.find((c) => Array.isArray(c.rawPatterns));

const EMPTY_RESULT = Object.freeze({
  flagged: false, severity: 'none', score: 0, escalate: false, categories: [],
  summary: buildSummary([], SUMMARY_PREFIXES),
});

const unique = (items) => [...new Set(items)];

function normalizeRole(opts) {
  const role = opts && typeof opts === 'object' ? opts.senderRole : undefined;
  const lower = typeof role === 'string' ? role.trim().toLowerCase() : '';
  return VALID_ROLES.has(lower) ? lower : null;
}

function excerptFor(tokens, match) {
  const from = Math.max(sentenceStart(tokens, match.start), match.start - EXCERPT_CONTEXT_TOKENS);
  return tokens.slice(from, match.end).join(' ');
}

function evaluateVariant(text, msg, role) {
  const tokens = toTokens(text);
  return findMatches(COMPILED, text).flatMap((match) => {
    const category = COMPILED.categories.get(match.categoryId);
    const outcome = resolveMatch(match, { category, tokens, msg, role, insultSet: INSULT_SET });
    if (!outcome || outcome.severity === 'none') return [];
    return [{
      categoryId: match.categoryId, matched: match.matched, group: match.group,
      severity: outcome.severity, notes: outcome.notes, excerpt: excerptFor(tokens, match),
    }];
  });
}

function rawPersonalInfoHits(raw, role) {
  if (!RAW_PII_CATEGORY) return [];
  const category = RAW_PII_CATEGORY;
  const outcome = resolveMatch(
    { kind: 'raw', severity: category.baseSeverity, start: 0, end: 0 },
    { category, tokens: [], msg: {}, role, insultSet: INSULT_SET },
  );
  if (!outcome) return [];
  return detectRawPersonalInfo(raw, category.rawPatterns).map((hit) => ({
    categoryId: category.id, matched: `${hit.type}: ${hit.value}`, group: null,
    severity: outcome.severity, notes: outcome.notes, excerpt: `${hit.type} ${hit.value}`,
  }));
}

/** Two passes: weapons escalation depends on whether a violent threat survived pass one. */
function collectHits(raw, variants, role) {
  const msg = scanMessageContext(variants);
  const firstPass = variants.flatMap((v) => evaluateVariant(v, msg, role));
  const hasViolence = firstPass.some((h) => h.categoryId === VIOLENCE_ID);
  const hits = hasViolence
    ? variants.flatMap((v) => evaluateVariant(v, { ...msg, hasViolence }, role))
    : firstPass;
  return [...hits, ...rawPersonalInfoHits(raw, role)];
}

function groomingSeverity(category, hits, allHits) {
  const hasSexualRequest = allHits.some((h) => h.categoryId === SEXUAL_ID
    && isAtLeast(h.severity, ESCALATION_SEVERITY));
  const { severity, combo } = aggregateGrooming(hits, hasSexualRequest);
  const labels = unique(hits.map((h) => category.signalGroups.find((g) => g.id === h.group)?.label))
    .filter(Boolean);
  const notes = [`signals: ${labels.join(', ')}`, ...(combo ? ['multiple grooming signals'] : [])];
  return { severity, notes };
}

function aggregateCategory(id, hits, allHits) {
  const category = COMPILED.categories.get(id);
  const top = hits.reduce((best, h) => (severityRank(h.severity) > severityRank(best.severity) ? h : best));
  const { severity, notes } = category.signalGroups
    ? groomingSeverity(category, hits, allHits)
    : { severity: top.severity, notes: unique(hits.filter((h) => h.severity === top.severity).flatMap((h) => h.notes)) };
  return {
    id,
    label: category.label,
    severity,
    matches: unique(hits.map((h) => h.matched)),
    reason: buildReason(category.description, notes),
    excerpt: top.excerpt,
  };
}

function aggregate(hits) {
  const ids = unique(hits.map((h) => h.categoryId));
  return ids.map((id) => aggregateCategory(id, hits.filter((h) => h.categoryId === id), hits));
}

/**
 * Analyze one message.
 * @param {string} text message body
 * @param {{ senderRole?: 'student'|'teacher'|'parent'|'admin' }} [opts]
 * @returns {{ flagged: boolean, severity: 'none'|'low'|'medium'|'high'|'critical', score: number,
 *   escalate: boolean, categories: Array<{ id: string, label: string, severity: string,
 *   matches: string[], reason: string }>, summary: string }}
 */
export function analyzeMessage(text, opts = {}) {
  const raw = (typeof text === 'string' ? text : String(text ?? '')).slice(0, MAX_MESSAGE_LENGTH);
  if (!raw.trim()) return EMPTY_RESULT;
  const role = normalizeRole(opts);
  const { variants } = normalize(raw);
  const sorted = sortCategories(aggregate(collectHits(raw, variants, role)), CATEGORY_ORDER);
  if (sorted.length === 0) return EMPTY_RESULT;
  const severity = maxSeverity(...sorted.map((c) => c.severity));
  return {
    flagged: true,
    severity,
    score: computeScore(sorted),
    escalate: isAtLeast(severity, ESCALATION_SEVERITY),
    categories: sorted.map(({ excerpt: _excerpt, ...category }) => category),
    summary: buildSummary(sorted, SUMMARY_PREFIXES),
  };
}
