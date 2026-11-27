import User from '../../models/User.js';
import { env } from '../../config/env.js';
import { recordAudit, AUDIT_ACTIONS } from '../audit/index.js';
import { isMember } from '../tenancy.js';

// The platform owner is a general (member) account whose VERIFIED email is listed in
// PLATFORM_OWNER_EMAILS. The flag is recomputed at every sign-in, so removing an email
// from the list revokes it, and an org account (admin, teacher...) never holds it.

const idStr = (x) => String(x?._id ?? x);

// Providers whose verified email we trust for the owner flag (demo tokens exist only in DEMO_MODE).
export const OWNER_SIGN_IN_PROVIDERS = Object.freeze(['google.com', 'password']);

const trustedProvider = (identity) => identity?.demo === true || OWNER_SIGN_IN_PROVIDERS.includes(identity?.signInProvider);

/** Should this account be a platform owner? (pure; exported for tests) */
export function shouldBeOwner(user, identity, allowlist = env.platformOwnerEmails) {
  if (!isMember(user) || user.isActive === false || identity?.emailVerified !== true) return false;
  if (!trustedProvider(identity)) return false;
  const email = String(identity.email || '').toLowerCase();
  return Boolean(email) && email === String(user.email).toLowerCase() && allowlist.includes(email);
}

/** Set or clear `platformRole` to match the allow-list. Audited when it changes. */
export async function syncPlatformRole(user, identity) {
  const want = shouldBeOwner(user, identity);
  const has = user.platformRole === 'owner';
  if (want === has) return;
  if (want) {
    await User.updateOne({ _id: user._id }, { $set: { platformRole: 'owner' } });
    user.set('platformRole', 'owner');
  } else {
    await User.updateOne({ _id: user._id }, { $unset: { platformRole: 1 } });
    user.set('platformRole', undefined);
  }
  await recordAudit({ user }, {
    action: want ? AUDIT_ACTIONS.PLATFORM_OWNER_GRANT : AUDIT_ACTIONS.PLATFORM_OWNER_REVOKE, targetType: 'User', targetId: user._id,
  });
}

/** Active platform owners (recipients for general-account safety alerts, reports and deletion requests). */
export async function ownerIds() {
  const owners = await User.find({ platformRole: 'owner', role: 'member', isActive: true }).select('_id').lean();
  return owners.map(idStr);
}
