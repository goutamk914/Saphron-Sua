import User from '../../models/User.js';
import School from '../../models/School.js';
import { env } from '../../config/env.js';
import { SELF_SIGNUP_ROLE } from '../../config/guards.js';
import { httpError } from '../../utils/asyncHandler.js';
import { isAgeLocked, AGE_MESSAGES } from './ageGate.js';

const DUPLICATE_KEY = 11000;

const isDuplicate = (err) => err?.code === DUPLICATE_KEY;

/** The account belongs to this sign-in (never hand back someone bound to another uid). */
const isSameIdentity = (user, identity) => (identity.demo ? !user.firebaseUid : user.firebaseUid === identity.uid);

function baseFields({ uid, email, name, picture, demo }, schoolId) {
  return {
    email,
    firebaseUid: uid && !demo ? uid : undefined,
    displayName: name || email.split('@')[0],
    photoURL: picture || '',
    school: schoolId,
  };
}

/** Only BOOTSTRAP_ADMIN_EMAILS may claim an empty database (pure; exported for tests). */
export const mayBootstrap = (identity, allowlist = env.bootstrapAdminEmails) => Boolean(identity?.email)
  && allowlist.includes(String(identity.email).toLowerCase());

let warnedNoBootstrapList = false;
function warnEmptyDatabase(identity) {
  if (env.bootstrapAdminEmails.length) {
    console.warn(identity
      ? '[auth] empty database: a sign-in not on BOOTSTRAP_ADMIN_EMAILS was refused.'
      : '[auth] empty database: waiting for an allow-listed BOOTSTRAP_ADMIN_EMAILS sign-in to set up the organization.');
    return;
  }
  if (warnedNoBootstrapList && identity) return;
  warnedNoBootstrapList = true;
  console.error('[auth] FATAL: the users collection is EMPTY and BOOTSTRAP_ADMIN_EMAILS is unset. Nobody can set up this '
    + 'organization. Set BOOTSTRAP_ADMIN_EMAILS=<owner email> in the environment and redeploy.');
}

/** True when a sign-in with no account could create one (allow-listed first user, or self-signup on). */
export async function canProvision(identity) {
  if (env.allowSelfSignup) return true;
  return (await User.estimatedDocumentCount()) === 0 && mayBootstrap(identity);
}

/**
 * Atomically create the owner admin on an empty database, but only for an allow-listed
 * email. Returns null when not allowed or another sign-in won the race (the unique
 * `bootstrapOwner` index rejects the second insert).
 */
async function createBootstrapAdmin(identity, schoolId) {
  if ((await User.estimatedDocumentCount()) > 0) return null;
  if (!mayBootstrap(identity)) {
    warnEmptyDatabase(identity);
    return null;
  }
  try {
    return await User.create({ ...baseFields(identity, schoolId), role: 'admin', bootstrapOwner: true });
  } catch (err) {
    if (isDuplicate(err)) return null; // lost a race; provisionUser re-reads below
    throw err;
  }
}

/**
 * Self-signup: always a general account (role "member", no school), active, and tied to no
 * organization. It must confirm its age (13+) before it can use anything (middleware/auth.js).
 * Joining a school later goes through a school-issued parent access code.
 */
async function createGeneralAccount(identity) {
  if (await isAgeLocked(identity.email)) throw httpError(403, AGE_MESSAGES.LOCKED, { ageLocked: true });
  return User.create({ ...baseFields(identity, undefined), role: SELF_SIGNUP_ROLE, isActive: true, pendingApproval: false });
}

/**
 * Create an account for a verified identity that has none.
 * @returns {Promise<object|null>} the new User document, or null when not allowed.
 */
export async function provisionUser(identity) {
  await User.init(); // make sure the unique indexes exist before racing on them
  // Only the first-user bootstrap admin is attached to the (single) organization; nobody else is.
  const org = await School.findOne().select('_id').lean();
  const admin = await createBootstrapAdmin(identity, org?._id);
  if (admin) return admin;
  const raced = await findRacedAccount(identity);
  if (raced || !env.allowSelfSignup) return raced;
  if ((await User.estimatedDocumentCount()) === 0) return null; // never self-signup into an unclaimed deployment
  try {
    return await createGeneralAccount(identity);
  } catch (err) {
    if (isDuplicate(err)) return findRacedAccount(identity);
    throw err;
  }
}

/**
 * Parallel first requests from one person race each other; the losers re-read the
 * account the winner just created, but only if it is bound to this same identity.
 */
async function findRacedAccount(identity) {
  const user = await User.findOne({ email: identity.email });
  return user && isSameIdentity(user, identity) ? user : null;
}

/** After the DB connects: shout if the org is unclaimed and nobody is allowed to claim it. Never throws. */
export async function checkBootstrapReadiness() {
  try {
    if ((await User.estimatedDocumentCount()) === 0) warnEmptyDatabase(null);
  } catch (err) {
    console.warn('[auth] bootstrap readiness check skipped:', err.name);
  }
}
