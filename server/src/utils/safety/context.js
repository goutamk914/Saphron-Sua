/**
 * Context detectors (the rule-based "NLP" layer).
 *
 * Each detector looks at the tokens AROUND a raw match inside the same
 * sentence and answers one question:
 *   - isNegated:            "i would NEVER hurt myself"
 *   - hasFirstPersonIntent: "IM GOING TO bring a gun", "I want to die"
 *   - isTargeted:           "YOU ARE so ugly" vs "ugly sweater day"
 * scanMessageContext() answers message-wide questions (time/place, plan
 * words, gaming context) that are not tied to a single match.
 */
import {
  BODY_NOUNS, FIRST_PERSON_SUBJECTS, GAMING_CONTEXT_PHRASES, INSULT_FILLERS, INSULT_TRAILERS,
  INTENT_VERBS, LITERAL_NOUN_INSULTS, NEGATORS, OTHER_SUBJECTS, PLACE_PHRASES,
  POSSESSIVE_TARGETS, SELF_HARM_PLAN_PHRASES, TARGET_PRONOUNS, TIME_PATTERNS, TIME_PHRASES,
  VOCATIVE_LEADS,
} from './contextLexicon.js';
import { canonicalize, SENTENCE_BREAK } from './normalize.js';
import { containsAnyPhrase, precedingTokens, sentenceStart, toTokens } from './tokens.js';

/** How many tokens before a match may hold a negator ("i would NEVER hurt myself"). */
const NEGATION_WINDOW = 3;
/** How far back to look for "i ... going to" before a harm word. */
const INTENT_WINDOW = 5;
/** Max filler/insult words between a pronoun and an insult ("you are SO VERY ugly"). */
const TARGET_WINDOW = 4;
const INFINITIVE_MARKER = 'to';

const toSet = (items) => new Set(items);
const toPhraseTokens = (items) => items.map((p) => toTokens(canonicalize(p)));

const NEGATOR_SET = toSet(NEGATORS);
const TARGET_SET = toSet(TARGET_PRONOUNS);
const POSSESSIVE_SET = toSet(POSSESSIVE_TARGETS);
const FILLER_SET = toSet(INSULT_FILLERS);
const TRAILER_SET = toSet(INSULT_TRAILERS);
const BODY_SET = toSet(BODY_NOUNS);
const LITERAL_NOUN_SET = toSet(LITERAL_NOUN_INSULTS);
const SUBJECT_SET = toSet(FIRST_PERSON_SUBJECTS);
const INTENT_SET = toSet(INTENT_VERBS);
const OTHER_SUBJECT_SET = toSet(OTHER_SUBJECTS);
const VOCATIVE_TOKENS = toPhraseTokens(VOCATIVE_LEADS);
const TIME_TOKENS = toPhraseTokens(TIME_PHRASES);
const PLACE_TOKENS = toPhraseTokens(PLACE_PHRASES);
const PLAN_TOKENS = toPhraseTokens(SELF_HARM_PLAN_PHRASES);
const GAMING_TOKENS = toPhraseTokens(GAMING_CONTEXT_PHRASES);

/** A negator within NEGATION_WINDOW tokens before the match (same sentence). */
export function isNegated(tokens, match) {
  return precedingTokens(tokens, match.start, NEGATION_WINDOW).some((t) => NEGATOR_SET.has(t));
}

/**
 * Chat drops the subject: "gonna kms" means "i'm gonna kms". Implied when the
 * sentence starts with nothing but intent verbs before the match.
 */
function hasImpliedSubject(tokens, match, window) {
  const startsSentence = sentenceStart(tokens, match.start) === match.start - window.length;
  return window.length > 0 && startsSentence
    && window.every((t) => INTENT_SET.has(t) || t === INFINITIVE_MARKER);
}

/**
 * First-person intent: a first-person subject right before the match ("i kms",
 * "i want to die" where the match is "want to die"), or a subject followed by
 * an intent verb ("im going to bring a gun"). Another subject in between
 * ("i heard HE will...") cancels it.
 */
export function hasFirstPersonIntent(tokens, match) {
  const window = precedingTokens(tokens, match.start, INTENT_WINDOW);
  const subjectIdx = window.findLastIndex((t) => SUBJECT_SET.has(t));
  if (subjectIdx === -1) return hasImpliedSubject(tokens, match, window);
  if (subjectIdx === window.length - 1) return true;
  const afterSubject = window.slice(subjectIdx + 1);
  if (afterSubject.some((t) => OTHER_SUBJECT_SET.has(t))) return false;
  return afterSubject.some((t) => INTENT_SET.has(t));
}

/** Index of the first non-filler token walking left from the match, plus how many were skipped. */
function walkBackOverFillers(tokens, start, insultSet) {
  const sentenceTokens = precedingTokens(tokens, start, TARGET_WINDOW + 1);
  const reversed = [...sentenceTokens].reverse();
  const skipped = reversed.findIndex((t) => !(FILLER_SET.has(t) || insultSet.has(t)));
  const count = skipped === -1 ? reversed.length : skipped;
  return { index: start - count - 1, skipped: count };
}

function hasAcceptableTrailer(tokens, end, insultSet, allowBodyNoun) {
  const next = tokens[end];
  return next === undefined || next === SENTENCE_BREAK || TRAILER_SET.has(next)
    || insultSet.has(next) || (allowBodyNoun && BODY_SET.has(next));
}

function endsWithVocative(tokens, index) {
  return VOCATIVE_TOKENS.some((lead) => {
    const from = index - lead.length + 1;
    return from >= 0 && lead.every((t, k) => tokens[from + k] === t);
  });
}

/**
 * Is an insult term aimed at a person?
 *  - pronoun + fillers + insult: "you are so ugly", "she is such a loser"
 *  - possessive / adjacent pronoun needs a sane next word: "your fat" yes, "your fat cat" no
 *  - vocative: "go away loser", "shut up idiot"
 */
export function isTargeted(tokens, match, insultSet) {
  const { index, skipped } = walkBackOverFillers(tokens, match.start, insultSet);
  if (index < 0 || tokens[index] === SENTENCE_BREAK || skipped > TARGET_WINDOW) return false;
  const anchor = tokens[index];
  if (TARGET_SET.has(anchor)) {
    if (POSSESSIVE_SET.has(anchor)) {
      if (skipped === 0 && LITERAL_NOUN_SET.has(match.text)) return false;
      return skipped > 0 || hasAcceptableTrailer(tokens, match.end, insultSet, true);
    }
    return skipped > 0 || hasAcceptableTrailer(tokens, match.end, insultSet, false);
  }
  return endsWithVocative(tokens, index) && hasAcceptableTrailer(tokens, match.end, insultSet, false);
}

function anyVariantHas(variantTokens, phraseLists, patterns = []) {
  return variantTokens.some((tokens) => containsAnyPhrase(tokens, phraseLists)
    || patterns.some((re) => re.test(tokens.join(' '))));
}

/**
 * Message-wide context, computed once across all normalization variants.
 * @param {string[]} variants canonical variants from normalize()
 */
export function scanMessageContext(variants) {
  const variantTokens = variants.map(toTokens);
  const hasPlace = anyVariantHas(variantTokens, PLACE_TOKENS);
  const hasTime = anyVariantHas(variantTokens, TIME_TOKENS, TIME_PATTERNS);
  return Object.freeze({
    hasPlace,
    hasTimePlace: hasPlace || hasTime,
    hasSelfHarmPlan: anyVariantHas(variantTokens, PLAN_TOKENS),
    hasGaming: anyVariantHas(variantTokens, GAMING_TOKENS),
  });
}
