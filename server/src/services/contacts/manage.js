import Contact from '../../models/Contact.js';
import User from '../../models/User.js';
import AccountReport from '../../models/AccountReport.js';
import { httpError } from '../../utils/asyncHandler.js';
import { assertId, sameId } from '../../utils/validate.js';
import { notify, notifyMany } from '../../utils/notify.js';
import { safePhotoURL } from '../../utils/profile.js';
import { recordAudit, AUDIT_ACTIONS } from '../audit/index.js';
import { ownerIds } from '../platform/owners.js';
import { disconnectUser } from '../../realtime/bus.js';
import { pairKey, otherParty } from './index.js';

// General-account contacts: request by exact email, accept, decline, remove, block, report.
// Privacy rules:
//  - A request gets the same reply whether or not the email has an account, and the
//    requester never sees an unanswered or declined request (no way to test which emails exist).
//  - A pending request is visible only to its recipient; a block only to the blocker.

const LIST_MAX = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
export const DECLINE_COOLDOWN_DAYS = 7;
const PEOPLE_FIELDS = 'displayName photoURL role isActive';
export const REQUEST_REPLY = Object.freeze({
  ok: true,
  message: 'If that email belongs to a Saphron Sua general account, they will get your request. You will see them in your contacts when they accept.',
});

const idStr = (x) => String(x?._id ?? x);
const person = (u) => ({ _id: idStr(u), displayName: u.displayName, photoURL: safePhotoURL(u.photoURL) });

/** Is this contact row visible to `me` at all? (pure) */
export function visibleTo(contact, me) {
  if (!sameId(contact.requester, me) && !sameId(contact.recipient, me)) return false;
  if (contact.status === 'accepted') return true;
  if (contact.status === 'pending') return sameId(contact.recipient, me);
  if (contact.status === 'blocked') return sameId(contact.blockedBy, me);
  return false; // declined: gone for both
}

async function loadMyContact(rawId, me) {
  const contact = await Contact.findById(assertId(rawId, 'contact id')).lean();
  if (!contact || !visibleTo(contact, me._id)) throw httpError(404, 'Contact not found.');
  return contact;
}

/** { contacts, incoming, blocked } for the contacts screen. */
export async function listContacts(me) {
  const rows = await Contact.find({ $or: [{ requester: me._id }, { recipient: me._id }] })
    .sort({ updatedAt: -1 }).limit(LIST_MAX).lean();
  const visible = rows.filter((c) => visibleTo(c, me._id));
  const people = await User.find({ _id: { $in: visible.map((c) => otherParty(c, me._id)) } }).select(PEOPLE_FIELDS).lean();
  const byId = new Map(people.map((u) => [idStr(u), u]));
  const item = (c) => ({ _id: idStr(c), user: person(byId.get(idStr(otherParty(c, me._id))) || { _id: otherParty(c, me._id), displayName: 'Unknown' }) });
  return {
    contacts: visible.filter((c) => c.status === 'accepted').map((c) => ({ ...item(c), since: c.respondedAt || c.updatedAt })),
    incoming: visible.filter((c) => c.status === 'pending').map((c) => ({ ...item(c), requestedAt: c.createdAt })),
    blocked: visible.filter((c) => c.status === 'blocked').map((c) => ({ ...item(c), blockedAt: c.updatedAt })),
  };
}

const tell = (userId, title, body) => notify(userId, { type: 'account', title, body, link: '/contacts' });

async function acceptRow(contact, accepter) {
  const respondedAt = new Date();
  const res = await Contact.updateOne({ _id: contact._id, status: 'pending' }, { $set: { status: 'accepted', respondedAt } });
  if (res.modifiedCount === 1) await tell(contact.requester, 'Contact request accepted', `${accepter.displayName} accepted your contact request.`);
  return res.modifiedCount === 1;
}

/** Find a general account that may receive a request from `me`, or null (never throws on "not found"). */
async function requestTarget(me, email) {
  const target = await User.findOne({ email, role: 'member', isActive: true, ageConfirmedAt: { $ne: null } }).select('_id displayName').lean();
  return target && !sameId(target, me._id) ? target : null;
}

/**
 * May a declined row be asked again by `me`? The person who declined may ask at any time; the
 * person who was declined must wait DECLINE_COOLDOWN_DAYS (pure; exported for tests).
 */
export function mayRequestAgain(contact, me, now = Date.now()) {
  if (contact.status !== 'declined') return false;
  if (sameId(contact.recipient, me)) return true;
  const since = new Date(contact.respondedAt || contact.updatedAt || 0).getTime();
  return now - since >= DECLINE_COOLDOWN_DAYS * DAY_MS;
}

async function createRequest(me, target, key) {
  try {
    await Contact.create({ pairKey: key, requester: me._id, recipient: target._id, status: 'pending' });
  } catch (err) {
    if (err.code === 11000) return; // a parallel request created the row: same outcome
    throw err;
  }
  await tell(target._id, 'New contact request', `${me.displayName} would like to connect with you.`);
}

async function renewDeclined(me, target, existing) {
  const res = await Contact.updateOne(
    { _id: existing._id, status: 'declined' },
    { $set: { status: 'pending', requester: me._id, recipient: target._id }, $unset: { respondedAt: 1 } },
  );
  if (res.modifiedCount === 1) await tell(target._id, 'New contact request', `${me.displayName} would like to connect with you.`);
}

/**
 * Send a contact request by exact email (runs in the background; the HTTP reply is always the
 * same). When the other person already asked us, this accepts theirs. A decline is a tombstone:
 * the declined requester may ask again only after DECLINE_COOLDOWN_DAYS.
 */
export async function requestContact(req, email) {
  const me = req.user;
  const target = await requestTarget(me, email);
  if (target) {
    const key = pairKey(me._id, target._id);
    const existing = await Contact.findOne({ pairKey: key }).lean();
    if (!existing) await createRequest(me, target, key);
    else if (existing.status === 'pending' && sameId(existing.requester, target._id)) await acceptRow(existing, me);
    else if (mayRequestAgain(existing, me._id)) await renewDeclined(me, target, existing);
  }
  await recordAudit(req, { action: AUDIT_ACTIONS.CONTACT_REQUEST, targetType: 'Contact' });
  return REQUEST_REPLY;
}

/** The recipient accepts a pending request. */
export async function acceptContact(req, rawId) {
  const contact = await loadMyContact(rawId, req.user);
  if (contact.status !== 'pending') throw httpError(409, 'This request is no longer pending.');
  if (!(await acceptRow(contact, req.user))) throw httpError(409, 'This request is no longer pending.');
  await recordAudit(req, { action: AUDIT_ACTIONS.CONTACT_ACCEPT, targetType: 'Contact', targetId: contact._id });
  const other = await User.findById(contact.requester).select(PEOPLE_FIELDS).lean();
  return { _id: idStr(contact), user: person(other), since: new Date() };
}

/** The recipient declines a pending request (the requester is not told). */
export async function declineContact(req, rawId) {
  const contact = await loadMyContact(rawId, req.user);
  if (contact.status !== 'pending') throw httpError(409, 'This request is no longer pending.');
  await Contact.updateOne({ _id: contact._id, status: 'pending' }, { $set: { status: 'declined', respondedAt: new Date() } });
  await recordAudit(req, { action: AUDIT_ACTIONS.CONTACT_DECLINE, targetType: 'Contact', targetId: contact._id });
}

/** Remove a contact, dismiss an incoming request, or (for the blocker) unblock. Messaging stops at once. */
export async function removeContact(req, rawId) {
  const contact = await loadMyContact(rawId, req.user);
  await Contact.deleteOne({ _id: contact._id });
  await recordAudit(req, { action: AUDIT_ACTIONS.CONTACT_REMOVE, targetType: 'Contact', targetId: contact._id, meta: { from: contact.status } });
}

/** Block: ends contact both ways immediately (no DMs, no new requests, group sends refused). */
export async function blockContact(req, rawId) {
  const contact = await loadMyContact(rawId, req.user);
  await Contact.updateOne({ _id: contact._id }, { $set: { status: 'blocked', blockedBy: req.user._id, respondedAt: new Date() } });
  disconnectUser([contact.requester, contact.recipient]); // typing, read receipts and presence stop now
  await recordAudit(req, { action: AUDIT_ACTIONS.CONTACT_BLOCK, targetType: 'Contact', targetId: contact._id });
}

/** Report the other person to the platform owners (optionally blocking them too). */
export async function reportContact(req, rawId, { reason, block }) {
  const contact = await loadMyContact(rawId, req.user);
  const subject = otherParty(contact, req.user._id);
  const report = await AccountReport.create({ reporter: req.user._id, subject, contact: contact._id, reason });
  if (block) await blockContact(req, rawId);
  await recordAudit(req, { action: AUDIT_ACTIONS.CONTACT_REPORT, targetType: 'AccountReport', targetId: report._id, meta: { block: Boolean(block) } });
  await notifyMany(await ownerIds(), {
    type: 'account', title: 'New report about a general account', body: 'Open the platform console to review it.',
    link: '/platform/reports', refModel: 'AccountReport', refId: report._id,
  });
  return report;
}
