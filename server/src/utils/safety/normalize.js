/**
 * Text normalization for the safety analyzer.
 *
 * Kids (and evaders) write "k1ll", "kiiiill", "k i l l", "ｋｉｌｌ", "u r",
 * "gonna", zero-width tricks and emoji. We reduce every message to CANONICAL
 * text: lowercase ASCII words separated by single spaces, with sentence breaks
 * kept as a standalone "." token so context windows never cross sentences.
 *
 * Because some transforms are ambiguous ("1" -> i or l; "kiiiill" -> "kiill" or
 * "kill"; "u r a" joined -> "ura"), normalize() returns several VARIANTS. The
 * analyzer evaluates each and keeps the strongest result. `text`/`tokens` are
 * the primary (most aggressively normalized) variant without sentence markers.
 */

export const SENTENCE_BREAK = '.';

/** Invisible characters used to split words (soft hyphen, zero-width space/joiners, BOM, variation selectors). */
const INVISIBLE_CODE_POINTS = Object.freeze([
  0x00ad, 0x034f, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064,
  0xfeff, 0xfe0e, 0xfe0f,
]);
const ZERO_WIDTH_RE = new RegExp(
  INVISIBLE_CODE_POINTS.map((cp) => String.fromCharCode(cp)).join('|'),
  'g',
);
const COMBINING_MARK_RE = /\p{M}/gu;
const CURLY_QUOTE_RE = /[‘’‛`´]/g;

/** High-signal emoji become words the lexicon can match. */
const EMOJI_TOKENS = Object.freeze({
  '🔪': 'knife', '🗡': 'knife', '🔫': 'gun', '💣': 'bomb', '🧨': 'bomb', '💊': 'pills',
  '💉': 'needle', '🚬': 'cigarette', '🍺': 'beer', '🍻': 'beer', '🥃': 'liquor', '🪢': 'rope',
  '🩸': 'blood', '🍆': 'eggplantemoji', '🍑': 'peachemoji', '💦': 'dropletsemoji',
  '👅': 'tongueemoji', '💀': 'skullemoji', '☠': 'skullemoji', '😂': 'laughemoji',
  '🤣': 'laughemoji', '🔥': 'fire', '🍃': 'leafemoji',
});
const EMOJI_RE = new RegExp(Object.keys(EMOJI_TOKENS).join('|'), 'gu');

const LEET_BASE = Object.freeze({ 0: 'o', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' });
const LEET_CHAR_RE = /[013457@$]/g;
const LEET_BANG_RE = /(?<=[a-z0-9@$])!(?=[a-z0-9@$])/g;

/** 3+ single characters separated by one separator: "k i l l", "k.i.l.l", "k-y-s". */
const SPACED_LETTERS_RE = /(^|[^a-z0-9@$])((?:[a-z0-9@$][ .\-_*]){2,}[a-z0-9@$])(?=$|[^a-z0-9@$])/g;
const SPACED_SEPARATOR_RE = /[ .\-_*]/g;

const CONTRACTIONS = Object.freeze([
  [/\bi'll\b/g, 'i will'], [/\bi'm\b/g, 'im'], [/\bi'd\b/g, 'i would'], [/\bi've\b/g, 'i have'],
  [/\b(?:you|u)'re\b/g, 'you are'], [/\bthey're\b/g, 'they are'], [/\bwe're\b/g, 'we are'],
  [/\bshe's\b/g, 'she is'], [/\bhe's\b/g, 'he is'], [/\bit's\b/g, 'it is'],
  [/\bthat's\b/g, 'that is'], [/\byou'll\b/g, 'you will'], [/\bwe'll\b/g, 'we will'],
]);

/** Single-token chat abbreviations -> canonical words. */
const SLANG = Object.freeze({
  u: 'you', yu: 'you', ya: 'you', r: 'are', ur: 'your', yur: 'your', yr: 'your',
  youre: 'you are', ure: 'you are', urself: 'yourself', theyre: 'they are', shes: 'she is',
  hes: 'he is', thats: 'that is', youll: 'you will', ppl: 'people', pls: 'please', plz: 'please',
  tmr: 'tomorrow', tmrw: 'tomorrow', tmrrw: 'tomorrow', tomorow: 'tomorrow', tomoro: 'tomorrow',
  '2moro': 'tomorrow', '2morrow': 'tomorrow', tn: 'tonight', tonite: 'tonight', '2nite': 'tonight',
  rn: 'right now', bc: 'because', cuz: 'because', coz: 'because', bcuz: 'because',
  gonna: 'going to', wanna: 'want to', gotta: 'got to', finna: 'going to', tryna: 'trying to',
  boutta: 'about to', bouta: 'about to', ima: 'im going to', imma: 'im going to',
  lemme: 'let me', gimme: 'give me', every1: 'everyone', everyi: 'everyone', some1: 'someone',
  somei: 'someone', no1: 'no one', h8: 'hate', h8s: 'hates', luv: 'love', abt: 'about',
  skool: 'school', wen: 'when', wat: 'what', wut: 'what', dnt: 'dont', ok: 'ok',
});

/** Multi-word forms folded into one canonical spelling. */
const MULTIWORD = Object.freeze([
  ['i am', 'im'], ['do not', 'dont'], ['does not', 'doesnt'], ['did not', 'didnt'],
  ['can not', 'cant'], ['cannot', 'cant'], ['will not', 'wont'], ['would not', 'wouldnt'],
  ['should not', 'shouldnt'], ['could not', 'couldnt'], ['is not', 'isnt'],
  ['are not', 'arent'], ['was not', 'wasnt'],
]).map(([from, to]) => [new RegExp(`(^| )${from}(?= |$)`, 'g'), `$1${to}`]);

const LETTER_RE = /[a-z]/;
const REPEAT_RUN_RE = /([a-z])\1{2,}/g;

const unique = (items) => [...new Set(items)];

/** Lowercase, strip invisible chars and diacritics, map emoji. */
function prepare(raw) {
  return String(raw ?? '')
    .replace(ZERO_WIDTH_RE, '')
    .replace(EMOJI_RE, (emoji) => ` ${EMOJI_TOKENS[emoji]} `)
    .normalize('NFKD')
    .replace(COMBINING_MARK_RE, '')
    .toLowerCase()
    .replace(CURLY_QUOTE_RE, "'");
}

/** "k i l l" / "k.i.l.l" -> "kill". */
function joinSpacedLetters(text) {
  return text.replace(SPACED_LETTERS_RE, (_m, lead, run) => lead + run.replace(SPACED_SEPARATOR_RE, ''));
}

/** Leetspeak on tokens that contain at least one letter ("420" stays a number). */
function applyLeet(text, oneAs) {
  return text.split(/\s+/).map((token) => {
    if (!LETTER_RE.test(token)) return token;
    return token
      .replace(LEET_BANG_RE, 'i')
      .replace(LEET_CHAR_RE, (ch) => (ch === '1' ? oneAs : LEET_BASE[ch]));
  }).join(' ');
}

function expandContractions(text) {
  return CONTRACTIONS.reduce((acc, [re, to]) => acc.replace(re, to), text).replace(/'/g, '');
}

/** Sentence punctuation -> " . "; other symbols -> space; keep "*" only inside words ("f*ck"). */
function cleanPunctuation(text, keepBreaks) {
  const withBreaks = text.replace(/[.,!?;:\n\r]+/g, keepBreaks ? ` ${SENTENCE_BREAK} ` : ' ');
  const tokens = withBreaks.replace(/[^a-z0-9*. ]+/g, ' ').split(' ').filter(Boolean);
  return tokens
    .map((t) => (t === SENTENCE_BREAK || LETTER_RE.test(t) ? t : t.replace(/\*/g, '')))
    .filter(Boolean)
    .join(' ');
}

function collapseRepeats(text, keep) {
  return text.replace(REPEAT_RUN_RE, (_m, ch) => ch.repeat(keep));
}

/** Token slang + multi-word canonical forms + tidy sentence markers. */
function canonicalTokens(text) {
  const expanded = text.split(' ').map((t) => SLANG[t] ?? t).join(' ');
  return MULTIWORD.reduce((acc, [re, to]) => acc.replace(re, to), expanded)
    .replace(/(?: \.)+/g, ' .')
    .replace(/^(?:\. )+|(?: \.)+$/g, '')
    .replace(/^\.$/, '')
    .trim();
}

/**
 * Canonicalize a lexicon entry or short phrase (no leet / join / collapse).
 * @param {string} phrase
 * @returns {string}
 */
export function canonicalize(phrase) {
  return canonicalTokens(cleanPunctuation(expandContractions(prepare(phrase)), false));
}

function buildVariants(raw) {
  const base = prepare(raw);
  const joined = unique([joinSpacedLetters(base), base]);
  const leeted = unique(joined.flatMap((t) => [applyLeet(t, 'i'), applyLeet(t, 'l'), t]));
  const cleaned = unique(leeted.map((t) => cleanPunctuation(expandContractions(t), true)));
  const collapsed = cleaned.flatMap((t) => [collapseRepeats(t, 2), collapseRepeats(t, 1)]);
  return unique(collapsed.map(canonicalTokens)).filter(Boolean);
}

/**
 * Normalize a message for matching.
 * @param {string} text raw message
 * @returns {{ text: string, tokens: string[], variants: string[] }}
 *   `text`/`tokens`: primary variant without sentence markers.
 *   `variants`: every canonical variant, WITH " . " sentence markers.
 */
export function normalize(text) {
  const variants = buildVariants(text);
  const primary = (variants[0] ?? '').split(' ').filter((t) => t && t !== SENTENCE_BREAK);
  return Object.freeze({
    text: primary.join(' '),
    tokens: Object.freeze(primary),
    variants: Object.freeze(variants),
  });
}
