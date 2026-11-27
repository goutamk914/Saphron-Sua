import User from '../../models/User.js';
import { httpError } from '../../utils/asyncHandler.js';
import { notifyMany } from '../../utils/notify.js';
import { adminIdsForSchool } from '../safetyService.js';
import { orgScope } from '../tenancy.js';

const idStr = (x) => String(x?._id ?? x);

/** Would this change take away the target's admin access? */
const removesAdmin = (target, patch) => target.role === 'admin' && target.isActive !== false
  && ((patch.role !== undefined && patch.role !== 'admin') || patch.isActive === false || patch.delete === true);

/**
 * 409 when an admin would remove their own admin access, or the target's organization would
 * be left without an active admin (recovery would need direct database access). Counted per org.
 */
export async function assertKeepsAnAdmin(req, target, patch) {
  if (!removesAdmin(target, patch)) return;
  if (idStr(target) === idStr(req.user)) throw httpError(409, 'You cannot remove your own admin access. Ask another admin.');
  const others = await User.countDocuments({ role: 'admin', isActive: true, ...orgScope(target.school), _id: { $ne: target._id } });
  if (others === 0) throw httpError(409, 'This is the last active admin. Add another admin first.');
}

/** Every admin hears about a new admin (in-app + email). */
export async function announceAdminGrant(req, user, reason) {
  const admins = await adminIdsForSchool(user.school);
  await notifyMany(admins.filter((id) => id !== idStr(user)), {
    type: 'account',
    title: 'A new administrator was added',
    body: `${user.displayName} was given admin access by ${req.user?.displayName || 'an administrator'}. Reason: ${reason}`,
    link: '/users',
    refModel: 'User',
    refId: user._id,
  }, { forceEmail: true });
}
