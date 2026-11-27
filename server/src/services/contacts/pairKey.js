// Pure helpers shared by the messaging policy and the contacts service (no database access).

const idStr = (x) => String(x?._id ?? x);

/** Order-independent key for a pair of users. */
export const pairKey = (a, b) => [idStr(a), idStr(b)].sort().join(':');

/** Every unordered pair among the ids (n*(n-1)/2 keys, duplicates ignored). */
export function allPairKeys(ids) {
  const unique = [...new Set(ids.map(idStr))];
  return unique.flatMap((a, i) => unique.slice(i + 1).map((b) => pairKey(a, b)));
}
