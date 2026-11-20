import User from '../../models/User.js';
import School from '../../models/School.js';
import { env } from '../../config/env.js';
import { SELF_SIGNUP_ROLE } from '../../config/guards.js';
import { notifyMany } from '../../utils/notify.js';
import { runInBackground } from '../../utils/background.js';
import { adminIdsForSchool } from '../safetyService.js';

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

/** True when a sign-in with no account could create one (first user, or self-signup on). */
export async function canProvision() {
  return env.allowSelfSignup || (await User.estimatedDocumentCount()) === 0;
}

/**
 * Atomically create the owner admin on an empty database. Returns null when another
 * sign-in won the race (the unique `bootstrapOwner` index rejects the second insert).
 */
async function createBootstrapAdmin(identity, schoolId) {
  if ((await User.estimatedDocumentCount()) > 0) return null;
  try {
    return await User.create({ ...baseFields(identity, schoolId), role: 'admin', bootstrapOwner: true });
  } catch (err) {
    if (isDuplicate(err)) return null; // lost a race; provisionUser re-reads below
    throw err;
  }
}

function notifyAdminsOfSignup(user) {
  runInBackground('notify', async () => notifyMany(await adminIdsForSchool(user.school), {
    type: 'account',
    title: 'New account waiting for approval',
    body: `${user.displayName} (${user.email}) signed up and is waiting for approval.`,
    link: '/users',
    refModel: 'User',
    refId: user._id,
  }));
}

/** Self-signup: always a parent, inactive and pending until an admin approves. */
async function createPendingSignup(identity, schoolId) {
  const user = await User.create({
    ...baseFields(identity, schoolId), role: SELF_SIGNUP_ROLE, isActive: false, pendingApproval: true,
  });
  notifyAdminsOfSignup(user);
  return user;
}

/**
 * Create an account for a verified identity that has none.
 * @returns {Promise<object|null>} the new User document, or null when not allowed.
 */
export async function provisionUser(identity) {
  await User.init(); // make sure the unique indexes exist before racing on them
  const org = await School.findOne().select('_id').lean();
  const admin = await createBootstrapAdmin(identity, org?._id);
  if (admin) return admin;
  const raced = await findRacedAccount(identity);
  if (raced || !env.allowSelfSignup) return raced;
  try {
    return await createPendingSignup(identity, org?._id);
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
