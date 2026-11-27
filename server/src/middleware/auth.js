import { firebaseAuth, isFirebaseReady } from '../config/firebase.js';
import { env } from '../config/env.js';
import User from '../models/User.js';
import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import { provisionUser, canProvision } from '../services/accounts/provision.js';
import { createCachedVerifier } from '../services/auth/tokenCache.js';
import { userLimiter } from '../http/rateLimits.js';
import { syncPlatformRole } from '../services/platform/owners.js';
import { AGE_MESSAGES } from '../services/accounts/ageGate.js';
import { isMember } from '../services/tenancy.js';

const LOGIN_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export const AUTH_MESSAGES = Object.freeze({
  VERIFY_EMAIL: 'Please verify your email address, then sign in again.',
  LINKED_ELSEWHERE: 'This email is linked to another sign-in.',
  PENDING: 'Your account is waiting for approval by your school administrator.',
  NO_ACCOUNT: 'No account provisioned for this identity. Contact your school admin.',
  DEACTIVATED: 'This account has been deactivated.',
  NOT_SET_UP: "This organization hasn't been set up yet.",
  STAFF_SSO: 'Staff accounts must sign in with your school Google or Microsoft account.',
});

const SSO_PROVIDERS = ['google.com', 'microsoft.com'];
const STAFF_ROLES = ['teacher', 'admin'];

/** Map a decoded Firebase ID token to our identity shape (pure; exported for tests). */
export function identityFromDecoded(decoded) {
  return {
    uid: decoded.uid,
    email: (decoded.email || '').toLowerCase(),
    name: decoded.name || '',
    picture: decoded.picture || '',
    emailVerified: decoded.email_verified === true,
    signInProvider: decoded.firebase?.sign_in_provider || '',
    secondFactor: decoded.firebase?.sign_in_second_factor || '',
    exp: typeof decoded.exp === 'number' ? decoded.exp : undefined,
  };
}

function demoIdentity(token) {
  if (!env.demoMode) throw httpError(401, 'Demo tokens are disabled.');
  const email = token.slice(5).toLowerCase().trim();
  if (!email) throw httpError(401, 'Malformed demo token.');
  return { uid: `demo_${email}`, email, name: '', picture: '', demo: true, emailVerified: true, signInProvider: 'demo' };
}

/**
 * Verify a bearer token and return the identity
 * { uid, email, name, picture, emailVerified, signInProvider, exp?, demo? }.
 *  - A real Firebase ID token (verified via the Admin SDK, including revocation).
 *  - A demo token "demo:<email>" - ONLY accepted when DEMO_MODE=true.
 * Throws HttpError(401) on failure. Shared by HTTP and Socket.IO.
 */
const verifyWithFirebase = async (token, checkRevoked) => identityFromDecoded(await firebaseAuth().verifyIdToken(token, checkRevoked));
const cachedVerify = createCachedVerifier(verifyWithFirebase);

export async function verifyToken(token, { forceRevocationCheck = false } = {}) {
  if (!token || typeof token !== 'string') throw httpError(401, 'Missing Authorization bearer token.');
  if (token.startsWith('demo:')) return demoIdentity(token);
  if (!isFirebaseReady()) {
    throw httpError(401, 'Firebase is not configured on the server. Set FIREBASE_* env vars or enable DEMO_MODE.');
  }
  try {
    return await cachedVerify(token, { forceRevocationCheck });
  } catch {
    throw httpError(401, 'Invalid or expired authentication token.');
  }
}

/** Staff must use district SSO (or Firebase MFA) when STAFF_SSO_REQUIRED=true (pure; exported for tests). */
export function staffSignInProblem(user, identity, required = env.staffSsoRequired) {
  if (!required || identity.demo || !STAFF_ROLES.includes(user.role)) return null;
  if (SSO_PROVIDERS.includes(identity.signInProvider) || identity.secondFactor) return null;
  return AUTH_MESSAGES.STAFF_SSO;
}

/**
 * Find the account for an identity. Lookup is by Firebase uid first; an email match
 * is only used when that account is not bound to a different uid AND the email is
 * verified (otherwise anyone could register a victim's email with a password).
 */
async function findUserFor(identity) {
  const { uid, email } = identity;
  if (identity.demo) return User.findOne({ email });
  const byUid = await User.findOne({ firebaseUid: uid });
  if (byUid) return byUid;
  if (!email) return null;
  const byEmail = await User.findOne({ email });
  if (!byEmail) return null;
  if (byEmail.firebaseUid && byEmail.firebaseUid !== uid) throw httpError(403, AUTH_MESSAGES.LINKED_ELSEWHERE);
  if (!identity.emailVerified) throw httpError(403, AUTH_MESSAGES.VERIFY_EMAIL);
  return byEmail;
}

async function provisionFor(identity) {
  if (!identity.demo && !identity.emailVerified) {
    if (await canProvision(identity)) throw httpError(403, AUTH_MESSAGES.VERIFY_EMAIL);
    return null;
  }
  return provisionUser(identity);
}

/** A general account must confirm it is 13+ before it can use anything but the age gate. */
export const needsAgeCheck = (user) => isMember(user) && !user.ageConfirmedAt;

function assertUsable(user, { allowPending, allowAgeCheck }) {
  if (user.pendingApproval) {
    if (allowPending) return;
    throw httpError(403, AUTH_MESSAGES.PENDING, { pending: true });
  }
  if (user.isActive === false) throw httpError(403, AUTH_MESSAGES.DEACTIVATED);
  if (needsAgeCheck(user) && !allowAgeCheck) throw httpError(403, AGE_MESSAGES.NEEDS_CHECK, { needsAgeCheck: true });
}

/** Bind a verified uid to an unbound account; the conditional update loses safely to a concurrent bind. */
async function bindUid(user, uid) {
  const res = await User.updateOne({ _id: user._id, firebaseUid: null }, { $set: { firebaseUid: uid } });
  if (res.modifiedCount !== 1) throw httpError(403, AUTH_MESSAGES.LINKED_ELSEWHERE);
  user.set('firebaseUid', uid);
}

async function touchLogin(user, identity) {
  if (!identity.demo && !user.firebaseUid && identity.uid) await bindUid(user, identity.uid);
  const stale = !user.lastLoginAt || Date.now() - user.lastLoginAt.getTime() > LOGIN_TOUCH_INTERVAL_MS;
  if (!stale) return;
  const lastLoginAt = new Date();
  await User.updateOne({ _id: user._id }, { $set: { lastLoginAt } });
  user.set('lastLoginAt', lastLoginAt);
}

/**
 * Load the application User for a verified identity.
 * opts.provision (default true) allows first-user/self-signup provisioning.
 * opts.allowPending (default false) lets a pending account through.
 * opts.allowAgeCheck (default false) lets a member that has not confirmed its age through
 * (GET /auth/me, POST /auth/me/age and the deletion request only).
 * Throws HttpError(403) when no account exists, it is pending or deactivated, or it still needs the age check.
 */
export async function resolveUser(identity, { provision = true, allowPending = false, allowAgeCheck = false } = {}) {
  const found = await findUserFor(identity);
  const user = found || (provision ? await provisionFor(identity) : null);
  if (!user) throw httpError(403, (await User.estimatedDocumentCount()) === 0 ? AUTH_MESSAGES.NOT_SET_UP : AUTH_MESSAGES.NO_ACCOUNT);
  assertUsable(user, { allowPending: allowPending || allowAgeCheck, allowAgeCheck });
  const sso = staffSignInProblem(user, identity);
  if (sso) throw httpError(403, sso);
  await touchLogin(user, identity);
  await syncPlatformRole(user, identity);
  return user;
}

export const bearerToken = (header = '') => (header.startsWith('Bearer ') ? header.slice(7).trim() : null);

export const authenticate = asyncHandler(async (req, _res, next) => {
  if (!req.authIdentity) req.authIdentity = await verifyToken(bearerToken(req.headers.authorization || ''));
  next();
});

export const loadUser = asyncHandler(async (req, _res, next) => {
  if (!req.user) req.user = await resolveUser(req.authIdentity);
  next();
});

/** Like loadUser, but a pending self-signup gets through (so it can see its waiting state). */
export const loadUserAllowingPending = asyncHandler(async (req, _res, next) => {
  if (!req.user) req.user = await resolveUser(req.authIdentity, { allowPending: true });
  next();
});

/** Like loadUserAllowingPending, and a general account that has not confirmed its age also gets through. */
export const loadUserAllowingAgeCheck = asyncHandler(async (req, _res, next) => {
  if (!req.user) req.user = await resolveUser(req.authIdentity, { allowPending: true, allowAgeCheck: true });
  next();
});

// Convenience: authenticate + per-user rate limit + loadUser (idempotent if applied twice).
export const requireAuth = [authenticate, userLimiter, loadUser];
// Same, but a pending self-signup gets through (parent-code redeem).
export const requireAuthAllowingPending = [authenticate, userLimiter, loadUserAllowingPending];
// Same, and a member before its age check gets through (GET /auth/me, POST /auth/me/age, deletion request).
export const requireAuthAllowingAgeCheck = [authenticate, userLimiter, loadUserAllowingAgeCheck];
