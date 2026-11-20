/**
 * Token helpers shared by the matcher and the context rules.
 * A "span" is { start, end } in TOKEN indices (end exclusive).
 */
import { SENTENCE_BREAK } from './normalize.js';

const PLURAL_SUFFIX = 's';

/** @param {string} text canonical text @returns {string[]} */
export function toTokens(text) {
  return text ? text.split(' ') : [];
}

/**
 * Does `entryTokens` match `tokens` starting at `index`? The LAST entry token
 * tolerates a plural "s" ("gun" matches "guns"). Returns end index or -1.
 */
export function matchAt(tokens, index, entryTokens) {
  const lastIdx = entryTokens.length - 1;
  const ok = entryTokens.every((entryToken, k) => {
    const token = tokens[index + k];
    return token === entryToken || (k === lastIdx && token === entryToken + PLURAL_SUFFIX);
  });
  return ok ? index + entryTokens.length : -1;
}

/** All spans where `phraseTokens` occurs in `tokens`. */
export function findPhraseSpans(tokens, phraseTokens) {
  return tokens.flatMap((_t, i) => {
    const end = matchAt(tokens, i, phraseTokens);
    return end === -1 ? [] : [{ start: i, end }];
  });
}

/** Spans for every regex match in canonical `text` (regex must align on word boundaries). */
export function findPatternSpans(text, pattern) {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const globalRe = new RegExp(pattern.source, flags);
  return [...text.matchAll(globalRe)]
    .filter((m) => m[0].trim().length > 0)
    .map((m) => {
      const leading = m[0].length - m[0].trimStart().length;
      const start = countSpaces(text.slice(0, m.index + leading));
      return { start, end: start + toTokens(m[0].trim()).length, text: m[0].trim() };
    });
}

function countSpaces(text) {
  return (text.match(/ /g) ?? []).length;
}

export function spansOverlap(a, b) {
  return a.start < b.end && b.start < a.end;
}

/** Index of the first token of the sentence containing `index`. */
export function sentenceStart(tokens, index) {
  const before = tokens.slice(0, index);
  return before.lastIndexOf(SENTENCE_BREAK) + 1;
}

/** Up to `size` tokens before `index`, never crossing a sentence break. */
export function precedingTokens(tokens, index, size) {
  return tokens.slice(Math.max(sentenceStart(tokens, index), index - size), index);
}

/** Does any phrase (token arrays) occur anywhere in `tokens`? */
export function containsAnyPhrase(tokens, phraseTokenLists) {
  return phraseTokenLists.some((phrase) => findPhraseSpans(tokens, phrase).length > 0);
}
