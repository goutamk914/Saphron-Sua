import User from '../../models/User.js';
import AgeLockout from '../../models/AgeLockout.js';
import Message from '../../models/Message.js';
import Conversation from '../../models/Conversation.js';
import { httpError } from '../../utils/asyncHandler.js';
import { lookupHash } from '../../utils/crypto.js';
import { normalizeEmail } from '../../utils/validate.js';
import { lockFirebaseUser } from '../../config/firebase.js';
import { disconnectUser } from '../../realtime/bus.js';
import { recordAudit, AUDIT_ACTIONS } from '../audit/index.js';
import { isMember } from '../tenancy.js';
import { anonymizeUser } from './anonymize.js';

// COPPA: general accounts are for people 13 and older. We ask for a date of birth once,
// keep only the time the age was confirmed, and never store the date itself. Someone
// younger is removed and their email is locked out of general sign-up for 30 days.
export const MIN_AGE = 13;
export const LOCKOUT_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const OLDEST_AGE = 120;
const LOCKOUT_CONTEXT = 'age-lockout';
const BIRTH_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const AGE_MESSAGES = Object.freeze({
  NEEDS_CHECK: 'Please confirm your date of birth to continue.',
  LOCKED: 'We could not create a general account for this email. Please join Saphron Sua through your school.',
  UNDER_AGE: 'We could not create a general account for you. Please join Saphron Sua through your school: ask your school for an access code or an account.',
});

/**
 * The address a lockout is keyed on: lowercased, with any "+tag" removed from the local part,
 * so "Kid+2@x.com" cannot dodge a lockout recorded for "kid@x.com" (pure; exported for tests).
 */
export function lockoutEmail(email) {
  const clean = normalizeEmail(email);
  const at = clean.lastIndexOf('@');
  if (at <= 0) return clean;
  return `${clean.slice(0, at).split('+')[0]}${clean.slice(at)}`;
}

const lockoutHash = (email) => lookupHash(LOCKOUT_CONTEXT, lockoutEmail(email));

/**
 * Parse a strict "YYYY-MM-DD" date of birth (a real calendar date, not in the future,
 * not more than 120 years ago). Pure; exported for tests.
 * @returns {{ year: number, month: number, day: number }}
 */
export function parseBirthDate(raw, now = new Date()) {
  const m = typeof raw === 'string' ? BIRTH_DATE_RE.exec(raw.trim()) : null;
  if (!m) throw httpError(400, 'birthDate must be a date in the form YYYY-MM-DD.');
  const [year, month, day] = m.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw httpError(400, 'birthDate is not a real date.');
  }
  if (date.getTime() > now.getTime()) throw httpError(400, 'birthDate cannot be in the future.');
  if (ageOn({ year, month, day }, now) > OLDEST_AGE) throw httpError(400, 'birthDate is not valid.');
  return { year, month, day };
}

/** Whole years of age on `now` (UTC). Pure; exported for tests. */
export function ageOn({ year, month, day }, now = new Date()) {
  const y = now.getUTCFullYear();
  const beforeBirthday = now.getUTCMonth() + 1 < month || (now.getUTCMonth() + 1 === month && now.getUTCDate() < day);
  return y - year - (beforeBirthday ? 1 : 0);
}

/** True when this email may not create a general account right now. */
export async function isAgeLocked(email) {
  if (!email) return false;
  return Boolean(await AgeLockout.exists({ emailHash: lockoutHash(email), expiresAt: { $gt: new Date() } }));
}

async function recordLockout(email, now) {
  const expiresAt = new Date(now.getTime() + LOCKOUT_DAYS * DAY_MS);
  await AgeLockout.updateOne({ emailHash: lockoutHash(email) }, { $set: { expiresAt } }, { upsert: true });
}

/** A brand-new account with nothing attached is deleted outright; anything else is anonymized. */
async function removeAccount(req, user) {
  const hasHistory = await Message.exists({ sender: user._id }) || await Conversation.exists({ participants: user._id });
  if (hasHistory) {
    await anonymizeUser({ req, reason: 'under minimum age' }, user);
    return;
  }
  await User.deleteOne({ _id: user._id });
  disconnectUser(user._id);
  await lockFirebaseUser(user.firebaseUid, { remove: true });
}

/**
 * POST /api/auth/me/age. Members only, once.
 * @returns {Promise<{ confirmed: boolean, user?: object, removed?: boolean, message?: string }>}
 */
export async function confirmAge(req, rawBirthDate) {
  const user = req.user;
  if (!isMember(user)) throw httpError(400, 'Age confirmation is only needed for general accounts.');
  const now = new Date();
  const birth = parseBirthDate(rawBirthDate, now);
  if (user.ageConfirmedAt) return { confirmed: true, user };
  if (ageOn(birth, now) >= MIN_AGE) {
    await User.updateOne({ _id: user._id }, { $set: { ageConfirmedAt: now } });
    user.set('ageConfirmedAt', now);
    await recordAudit(req, { action: AUDIT_ACTIONS.ACCOUNT_AGE_CONFIRMED, targetType: 'User', targetId: user._id });
    return { confirmed: true, user };
  }
  await recordLockout(user.email, now);
  await recordAudit(req, { action: AUDIT_ACTIONS.ACCOUNT_AGE_REFUSED, targetType: 'User', targetId: user._id });
  await removeAccount(req, user.toObject ? user.toObject() : user);
  return { confirmed: false, removed: true, message: AGE_MESSAGES.UNDER_AGE };
}
