import User from '../../models/User.js';
import Classroom from '../../models/Classroom.js';
import { lockFirebaseUser } from '../../config/firebase.js';
import { disconnectUser } from '../../realtime/bus.js';
import { removeGuardianLinks } from './guardianLinks.js';

// Approved deletion: the account is anonymized, not hard-deleted. Messages the person sent
// stay (schools must retain communication records) but now show "Deleted user"; their
// name, email, photo, sign-in binding, family links and push subscriptions are removed.
export const DELETED_NAME = 'Deleted user';
export const deletedEmail = (id) => `deleted+${String(id)}@invalid`;

async function unlinkFamily(ctx, user) {
  if (user.role === 'student') await removeGuardianLinks(ctx, user._id, (user.guardians || []).map(String));
  if (user.role === 'parent') {
    for (const childId of user.children || []) await removeGuardianLinks(ctx, childId, [user._id]);
  }
}

/**
 * @param {object} ctx { req, reason }
 * @param {object} user lean user
 * @returns {Promise<{ firebase: string }>}
 */
export async function anonymizeUser(ctx, user) {
  await unlinkFamily(ctx, user);
  await Classroom.updateMany({ students: user._id }, { $pull: { students: user._id } });
  await User.updateOne({ _id: user._id }, {
    $set: {
      displayName: DELETED_NAME, email: deletedEmail(user._id), photoURL: '', isActive: false, pendingApproval: false,
      children: [], guardians: [], guardianHolds: [], pushSubscriptions: [], settings: {}, deletedAt: new Date(),
    },
    $unset: { firebaseUid: 1, gradeLevel: 1, lastLoginAt: 1 },
  });
  disconnectUser(user._id);
  return { firebase: await lockFirebaseUser(user.firebaseUid, { remove: true }) };
}
