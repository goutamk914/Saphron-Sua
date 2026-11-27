import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import User from '../models/User.js';
import { requireText, optionalQueryEnum, parseLimit } from '../utils/validate.js';
import { disconnectUser } from '../realtime/bus.js';
import { lockFirebaseUser, unlockFirebaseUser } from '../config/firebase.js';
import { DELETION_STATUSES } from '../models/DeletionRequest.js';
import { recordAudit, AUDIT_ACTIONS } from '../services/audit/index.js';
import { assertKeepsAnAdmin } from '../services/accounts/adminGuards.js';
import { listDeletionRows, decideDeletion } from '../services/accounts/deletionRequests.js';
import { isMember } from '../services/tenancy.js';
import { listPlatformUsers, loadPlatformUser, platformProfileOf, listOrgsWithCounts } from '../services/platform/users.js';
import { listReports, updateReport } from '../services/platform/reports.js';

// /api/platform: platform owner only (middleware/platform.js). Profiles, orgs, the reports
// queue and general-account deletion requests. There are no message endpoints. Every call
// writes an audit row.

const REASON_MIN = 3;
const REASON_MAX = 200;

const audit = (req, action, extra = {}) => recordAudit(req, { action, ...extra });

// GET /api/platform/users?q=&org=<id|general>&role=&status=active|inactive|pending&cursor=
export const getUsers = asyncHandler(async (req, res) => {
  const page = await listPlatformUsers(req.query);
  await audit(req, AUDIT_ACTIONS.PLATFORM_USERS_LIST, { targetType: 'User', meta: { count: page.users.length, search: Boolean(req.query.q) } });
  res.json(page);
});

// GET /api/platform/users/:id
export const getUser = asyncHandler(async (req, res) => {
  const user = await loadPlatformUser(req.params.id);
  await audit(req, AUDIT_ACTIONS.PLATFORM_USER_READ, { targetType: 'User', targetId: user._id });
  res.json({ user: await platformProfileOf(user) });
});

const reasonFrom = (body) => requireText(body?.reason, 'reason', REASON_MAX, { min: REASON_MIN });

// POST /api/platform/users/:id/deactivate { reason }
export const deactivate = asyncHandler(async (req, res) => {
  const reason = reasonFrom(req.body);
  const user = await loadPlatformUser(req.params.id);
  if (String(user._id) === String(req.user._id)) throw httpError(409, 'You cannot deactivate your own account here.');
  await assertKeepsAnAdmin(req, user, { isActive: false });
  await User.updateOne({ _id: user._id }, { $set: { isActive: false } });
  disconnectUser(user._id);
  await lockFirebaseUser(user.firebaseUid);
  await audit(req, AUDIT_ACTIONS.PLATFORM_USER_DEACTIVATE, { targetType: 'User', targetId: user._id, reason, meta: { role: user.role } });
  res.json({ user: await platformProfileOf({ ...user, isActive: false }) });
});

// POST /api/platform/users/:id/reactivate { reason }
export const reactivate = asyncHandler(async (req, res) => {
  const reason = reasonFrom(req.body);
  const user = await loadPlatformUser(req.params.id);
  if (user.deletedAt) throw httpError(409, 'A deleted account cannot be reactivated.');
  await User.updateOne({ _id: user._id }, { $set: { isActive: true } });
  disconnectUser(user._id);
  await unlockFirebaseUser(user.firebaseUid);
  await audit(req, AUDIT_ACTIONS.PLATFORM_USER_REACTIVATE, { targetType: 'User', targetId: user._id, reason, meta: { role: user.role } });
  res.json({ user: await platformProfileOf({ ...user, isActive: true }) });
});

// GET /api/platform/orgs
export const getOrgs = asyncHandler(async (req, res) => {
  const result = await listOrgsWithCounts();
  await audit(req, AUDIT_ACTIONS.PLATFORM_ORGS_LIST, { targetType: 'School', meta: { count: result.orgs.length } });
  res.json(result);
});

// GET /api/platform/reports?kind=contact|safety&status=
export const getReports = asyncHandler(async (req, res) => {
  const reports = await listReports(req.query);
  await audit(req, AUDIT_ACTIONS.PLATFORM_REPORTS_LIST, { targetType: 'Report', meta: { count: reports.length } });
  res.json({ reports });
});

// PATCH /api/platform/reports/:id { kind, status, note? }
export const patchReport = asyncHandler(async (req, res) => {
  const report = await updateReport(req, req.params.id, req.body);
  await audit(req, AUDIT_ACTIONS.PLATFORM_REPORT_UPDATE, { targetType: report.kind === 'contact' ? 'AccountReport' : 'SafetyAlert', targetId: report._id, meta: { status: report.status } });
  res.json({ report });
});

// GET /api/platform/deletion-requests?status= (general accounts only)
export const getDeletionRequests = asyncHandler(async (req, res) => {
  const status = optionalQueryEnum(req.query.status, 'status', DELETION_STATUSES);
  const requests = await listDeletionRows({ status, limit: parseLimit(req.query.limit), userMatch: { 'u.role': 'member' } });
  await audit(req, AUDIT_ACTIONS.PLATFORM_DELETIONS_LIST, { targetType: 'User', meta: { count: requests.length } });
  res.json({ requests });
});

// POST /api/platform/deletion-requests/:id { action: 'approve'|'deny' }
export const postDeletionDecision = asyncHandler(async (req, res) => {
  const status = await decideDeletion(req, {
    id: req.params.id, action: req.body?.action, mayDecide: isMember, auditAction: AUDIT_ACTIONS.PLATFORM_DELETION_DECISION,
  });
  res.json({ ok: true, status });
});
