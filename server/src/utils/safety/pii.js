/**
 * Personal-information detectors that must run on the ORIGINAL text, because
 * normalization destroys digits, "@" and dots (phone numbers, emails, links).
 * Patterns live in lexicon.js (`rawPatterns` on the personal_info category).
 * Earlier detectors claim their span so an email is not also reported as a link.
 */

function findAll(text, re) {
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  return [...text.matchAll(new RegExp(re.source, flags))]
    .map((m) => ({ value: m[0].trim(), start: m.index, end: m.index + m[0].length }));
}

function overlapsAny(hit, claimed) {
  return claimed.some((c) => hit.start < c.end && c.start < hit.end);
}

/**
 * @param {string} raw original message text
 * @param {ReadonlyArray<{ type: string, re: RegExp }>} rawPatterns
 * @returns {Array<{ type: string, value: string }>}
 */
export function detectRawPersonalInfo(raw, rawPatterns) {
  const text = String(raw ?? '');
  const { hits } = rawPatterns.reduce((acc, { type, re }) => {
    const fresh = findAll(text, re).filter((h) => !overlapsAny(h, acc.claimed));
    return {
      claimed: [...acc.claimed, ...fresh],
      hits: [...acc.hits, ...fresh.map((h) => ({ type, value: h.value }))],
    };
  }, { claimed: [], hits: [] });
  return hits;
}
