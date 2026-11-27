import DeletionRequest from '../../models/DeletionRequest.js';
import User from '../../models/User.js';
import { httpError } from '../../utils/asyncHandler.js';
import { assertId } from '../../utils/validate.js';
import { recordAudit } from '../audit/index.js';
import { anonymizeUser } from './anonymize.js';
import { assertKeepsAnAdmin } from './adminGuards.js';

// Deletion requests are decided inside the requester's tenant: an org admin decides for
// their own organization's accounts; the platform owners decide for general accounts.

export const DELETION_ACTIONS = Object.freeze(['approve', 'deny']);

/**
 * Newest requests whose user matches `userMatch` (a filter on the joined user, e.g.
 * { 'u.school': orgId } or { 'u.role': 'member' }).
 */
export async function listDeletionRows({ status, limit, userMatch }) {
  const rows = await DeletionRequest.aggregate([
    { $match: status ? { status } : {} },
    { $sort: { createdAt: -1 } },
    { $lookup: { from: 'users', localField: 'user', foreignField: '_id', as: 'u', pipeline: [{ $project: { displayName: 1, email: 1, role: 1, isActive: 1, school: 1 } }] } },
    { $unwind: '$u' },
    { $match: userMatch },
    { $limit: limit },
  ]);
  const shaped = rows.map(({ u, ...r }) => ({ ...r, user: { _id: u._id, displayName: u.displayName, email: u.email, role: u.role, isActive: u.isActive } }));
  return DeletionRequest.populate(shaped, { path: 'decidedBy', select: 'displayName' });
}

/**
 * Approve (anonymize) or deny one pending request. `mayDecide(user)` says whether the caller's
 * tenant covers this user; anyone else gets a 404 (ids in other tenants are not confirmed).
 */
export async function decideDeletion(req, { id, action, mayDecide, auditAction }) {
  if (!DELETION_ACTIONS.includes(action)) throw httpError(400, 'action must be approve or deny.');
  const request = await DeletionRequest.findOne({ _id: assertId(id, 'request id'), status: 'pending' }).lean();
  const user = request ? await User.findById(request.user).lean() : null;
  if (!request || !user || !mayDecide(user)) throw httpError(404, 'No pending deletion request with that id.');
  if (action === 'approve') await assertKeepsAnAdmin(req, user, { delete: true });
  const status = action === 'approve' ? 'approved' : 'denied';
  const claimed = await DeletionRequest.updateOne({ _id: request._id, status: 'pending' }, { $set: { status, decidedBy: req.user._id, decidedAt: new Date() } });
  if (!claimed.modifiedCount) throw httpError(409, 'This request was already decided.');
  const result = action === 'approve' ? await anonymizeUser({ req, reason: 'deletion request' }, user) : {};
  await recordAudit(req, { action: auditAction, targetType: 'User', targetId: request.user, meta: { action, firebase: result.firebase || 'n/a' } });
  return status;
}
