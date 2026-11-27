import DeletionRequest, { DELETION_STATUSES } from '../models/DeletionRequest.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { optionalText, optionalQueryEnum, parseLimit } from '../utils/validate.js';
import { notifyMany } from '../utils/notify.js';
import { recordAudit, AUDIT_ACTIONS } from '../services/audit/index.js';
import { adminIdsForSchool } from '../services/safetyService.js';
import { ownerIds } from '../services/platform/owners.js';
import { isMember, sameSchool, isOrgRole } from '../services/tenancy.js';
import { listDeletionRows, decideDeletion } from '../services/accounts/deletionRequests.js';

const REASON_MAX = 500;

/** A general account's request goes to the platform owners; an org account's to its own org's admins. */
async function notifyDeciders(user, requestId) {
  const member = isMember(user);
  const deciders = member ? await ownerIds() : await adminIdsForSchool(user.school);
  await notifyMany(deciders.filter((id) => id !== String(user._id)), {
    type: 'account', title: 'Account deletion requested',
    body: member
      ? `${user.displayName} (general account) asked for their account to be deleted. Review it in the platform console.`
      : `${user.displayName} asked for their account to be deleted. Review it under People > Deletion requests.`,
    link: member ? '/platform/users' : '/users', refModel: 'User', refId: user._id,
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
  await notifyDeciders(req.user, request._id);
  return res.status(202).json({ ok: true });
});

// GET /api/admin/deletion-requests?status=pending (the admin's own organization only)
export const listDeletionRequests = asyncHandler(async (req, res) => {
  const status = optionalQueryEnum(req.query.status, 'status', DELETION_STATUSES);
  const schoolId = req.user.school || null;
  const rows = schoolId ? await listDeletionRows({ status, limit: parseLimit(req.query.limit), userMatch: { 'u.school': schoolId } }) : [];
  res.json({ requests: rows });
});

// POST /api/admin/deletion-requests/:id { action: 'approve'|'deny' }
export const decideDeletionRequest = asyncHandler(async (req, res) => {
  const status = await decideDeletion(req, {
    id: req.params.id,
    action: req.body?.action,
    mayDecide: (user) => isOrgRole(user.role) && sameSchool(user.school, req.user.school),
    auditAction: AUDIT_ACTIONS.DELETION_DECISION,
  });
  res.json({ ok: true, status });
});
