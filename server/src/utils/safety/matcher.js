/**
 * Lexicon compiler + raw matcher.
 *
 * compileLexicon() canonicalizes every lexicon entry once (module load) and
 * indexes entries by their first token, so matching a message is a single pass
 * over its tokens. findMatches() returns raw hits AFTER benign-idiom
 * suppression; context rules (negation, target, intent) run later in rules.js.
 */
import { canonicalize } from './normalize.js';
import { findPatternSpans, findPhraseSpans, matchAt, spansOverlap, toTokens } from './tokens.js';

const PLURAL_SUFFIX = 's';
const MIN_PLURAL_STRIP_LENGTH = 3;

function compileEntry(category, rawText, kind, group) {
  const text = canonicalize(rawText);
  const severity = category.severityOverrides?.[text]
    ?? category.severityOverrides?.[rawText]
    ?? group?.severity
    ?? category.baseSeverity;
  return Object.freeze({
    categoryId: category.id, text, tokens: toTokens(text), kind, severity, group: group?.id ?? null,
  });
}

function compileCategoryEntries(category) {
  if (category.signalGroups) {
    return category.signalGroups.flatMap((group) => [
      ...group.phrases.map((p) => compileEntry(category, p, 'phrase', group)),
      ...group.patterns.map((re) => ({ ...compileEntry(category, '', 'pattern', group), re })),
    ]);
  }
  return [
    ...category.terms.map((t) => compileEntry(category, t, 'term')),
    ...category.phrases.map((p) => compileEntry(category, p, 'phrase')),
    ...category.patterns.map((re) => ({ ...compileEntry(category, '', 'pattern'), re })),
  ];
}

function indexByFirstToken(entries) {
  return entries.reduce((index, entry) => {
    const key = entry.tokens[0];
    return index.set(key, [...(index.get(key) ?? []), entry]);
  }, new Map());
}

/**
 * @param {ReadonlyArray<object>} lexicon category definitions (lexicon.js)
 * @param {ReadonlyArray<string>} globalBenign phrases that neutralize any category
 */
export function compileLexicon(lexicon, globalBenign) {
  const entries = lexicon.flatMap(compileCategoryEntries).filter((e) => e.kind === 'pattern' || e.tokens.length);
  const wordEntries = entries.filter((e) => e.kind !== 'pattern');
  const benignByCategory = new Map(lexicon.map((c) => [c.id, {
    phrases: (c.benign ?? []).map((b) => toTokens(canonicalize(b))),
    patterns: c.benignPatterns ?? [],
  }]));
  return Object.freeze({
    categories: new Map(lexicon.map((c) => [c.id, c])),
    index: indexByFirstToken(wordEntries),
    patternEntries: entries.filter((e) => e.kind === 'pattern'),
    globalBenign: globalBenign.map((b) => toTokens(canonicalize(b))),
    benignByCategory,
  });
}

function candidatesAt(compiled, token) {
  const exact = compiled.index.get(token) ?? [];
  const canStrip = token.endsWith(PLURAL_SUFFIX) && token.length >= MIN_PLURAL_STRIP_LENGTH;
  const stripped = canStrip ? (compiled.index.get(token.slice(0, -1)) ?? []) : [];
  return [...exact, ...stripped];
}

function wordMatches(compiled, tokens) {
  return tokens.flatMap((token, i) => candidatesAt(compiled, token).flatMap((entry) => {
    const end = matchAt(tokens, i, entry.tokens);
    return end === -1 ? [] : [{ ...entry, start: i, end, matched: tokens.slice(i, end).join(' ') }];
  }));
}

function patternMatches(compiled, text) {
  return compiled.patternEntries.flatMap((entry) => findPatternSpans(text, entry.re)
    .map((span) => ({ ...entry, start: span.start, end: span.end, matched: span.text })));
}

function benignSpans(compiled, tokens, text, categoryId) {
  const own = compiled.benignByCategory.get(categoryId) ?? { phrases: [], patterns: [] };
  return [
    ...[...compiled.globalBenign, ...own.phrases].flatMap((p) => findPhraseSpans(tokens, p)),
    ...own.patterns.flatMap((re) => findPatternSpans(text, re)),
  ];
}

/** Drop a match fully contained in a longer match of the same category. */
function isContainedInLonger(match, all) {
  return all.some((other) => other !== match
    && other.categoryId === match.categoryId
    && other.start <= match.start && other.end >= match.end
    && (other.end - other.start) > (match.end - match.start));
}

/**
 * Raw lexicon hits in one canonical variant, minus benign idioms.
 * @returns {Array<{categoryId, text, matched, kind, severity, group, start, end}>}
 */
export function findMatches(compiled, text) {
  const tokens = toTokens(text);
  const raw = [...wordMatches(compiled, tokens), ...patternMatches(compiled, text)];
  const benignCache = new Map();
  const getBenign = (id) => {
    if (!benignCache.has(id)) benignCache.set(id, benignSpans(compiled, tokens, text, id));
    return benignCache.get(id);
  };
  const notBenign = raw.filter((m) => !getBenign(m.categoryId).some((b) => spansOverlap(m, b)));
  return notBenign.filter((m) => !isContainedInLonger(m, notBenign));
}
