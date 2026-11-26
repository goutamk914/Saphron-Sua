import DeletionRequest, { DELETION_STATUSES } from '../models/DeletionRequest.js';
import User from '../models/User.js';
import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import { assertId, optionalText, optionalQueryEnum, parseLimit } from '../utils/validate.js';
import { notifyMany } from '../utils/notify.js';
import { recordAudit, AUDIT_ACTIONS } from '../services/audit/index.js';
import { adminIdsForSchool } from '../services/safetyService.js';
import { anonymizeUser } from '../services/accounts/anonymize.js';
import { assertKeepsAnAdmin } from '../services/accounts/adminGuards.js';

const REASON_MAX = 500;
const ACTIONS = ['approve', 'deny'];

async function notifyAdmins(user, requestId) {
  const admins = await adminIdsForSchool(user.school);
  await notifyMany(admins.filter((id) => id !== String(user._id)), {
    type: 'account', title: 'Account deletion requested',
    body: `${user.displayName} asked for their account to be deleted. Review it under People > Deletion requests.`,
    link: '/users', refModel: 'User', refId: user._id,
  });
  return requestId;
}

// POST /api/auth/me/deletion-request { reason? } - pending accounts may call this too. Idempotent.
export const requestDeletion = asyncHandler(async (req, res) => {
  const reason = optionalText(req.body?.reason, 'reason', REASON_MAX) || '';
  const open = await DeletionRequest.findOne({ user: req.user._id, status: 'pending' }).lean();
  if (open) return res.status(202).json({ ok: true });
  let request;
  try {
    request = await DeletionRequest.create({ user: req.user._id, reason });
  } catch (err) {
    if (err.code === 11000) return res.status(202).json({ ok: true }); // a parallel request won
    throw err;
  }
  await recordAudit(req, { action: AUDIT_ACTIONS.DELETION_REQUEST, targetType: 'User', targetId: req.user._id });
  await notifyAdmins(req.user, request._id);
  return res.status(202).json({ ok: true });
});

// GET /api/admin/deletion-requests?status=pending
export const listDeletionRequests = asyncHandler(async (req, res) => {
  const status = optionalQueryEnum(req.query.status, 'status', DELETION_STATUSES);
  const rows = await DeletionRequest.find(status ? { status } : {}).sort({ createdAt: -1 }).limit(parseLimit(req.query.limit))
    .populate('user', 'displayName email role isActive').populate('decidedBy', 'displayName').lean();
  res.json({ requests: rows });
});

// POST /api/admin/deletion-requests/:id { action: 'approve'|'deny' }
export const decideDeletionRequest = asyncHandler(async (req, res) => {
  const action = req.body?.action;
  if (!ACTIONS.includes(action)) throw httpError(400, 'action must be approve or deny.');
  const request = await DeletionRequest.findOne({ _id: assertId(req.params.id, 'request id'), status: 'pending' }).lean();
  if (!request) throw httpError(404, 'No pending deletion request with that id.');
  const user = await User.findById(request.user).lean();
  if (action === 'approve' && user) await assertKeepsAnAdmin(req, user, { delete: true });
  const status = action === 'approve' ? 'approved' : 'denied';
  const claimed = await DeletionRequest.updateOne({ _id: request._id, status: 'pending' }, { $set: { status, decidedBy: req.user._id, decidedAt: new Date() } });
  if (!claimed.modifiedCount) throw httpError(409, 'This request was already decided.');
  const result = action === 'approve' && user ? await anonymizeUser({ req, reason: 'deletion request' }, user) : {};
  await recordAudit(req, { action: AUDIT_ACTIONS.DELETION_DECISION, targetType: 'User', targetId: request.user, meta: { action, firebase: result.firebase || 'n/a' } });
  res.json({ ok: true, status });
});
