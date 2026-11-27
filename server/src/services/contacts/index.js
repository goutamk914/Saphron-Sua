import Contact from '../../models/Contact.js';
import { pairKey, allPairKeys } from './pairKey.js';

// Shared contact lookups for messaging policy and the contacts API (members only).

export { pairKey, allPairKeys };

const idStr = (x) => String(x?._id ?? x);

/** The other person in a contact row (pure). */
export const otherParty = (contact, me) => (idStr(contact.requester) === idStr(me) ? contact.recipient : contact.requester);

/** Ids of everyone the user has an accepted contact with. */
export async function acceptedContactIds(userId) {
  const rows = await Contact.find({ status: 'accepted', $or: [{ requester: userId }, { recipient: userId }] })
    .select('requester recipient').lean();
  return rows.map((c) => idStr(otherParty(c, userId)));
}

/** True when either user has blocked the other. */
export async function isBlockedBetween(a, b) {
  return Boolean(await Contact.exists({ pairKey: pairKey(a, b), status: 'blocked' }));
}

/** Pair keys (see pairKey) of the accepted contacts among these users, for group checks. */
export async function acceptedPairsAmong(ids) {
  const keys = allPairKeys(ids);
  if (!keys.length) return new Set();
  const rows = await Contact.find({ pairKey: { $in: keys }, status: 'accepted' }).select('pairKey').lean();
  return new Set(rows.map((r) => r.pairKey));
}

/** Ids among `others` that have a block with `me` (either direction). */
export async function blockedAmong(me, others) {
  const byKey = new Map(others.filter((o) => idStr(o) !== idStr(me)).map((o) => [pairKey(me, o), idStr(o)]));
  if (!byKey.size) return new Set();
  const rows = await Contact.find({ pairKey: { $in: [...byKey.keys()] }, status: 'blocked' }).select('pairKey').lean();
  return new Set(rows.map((r) => byKey.get(r.pairKey)));
}

/** True when `me` is blocked by or has blocked any of `others`. */
export async function hasBlockWithAny(me, others) {
  const keys = others.filter((o) => idStr(o) !== idStr(me)).map((o) => pairKey(me, o));
  if (!keys.length) return false;
  return Boolean(await Contact.exists({ pairKey: { $in: keys }, status: 'blocked' }));
}
