import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import User, { ROLES } from '../models/User.js';
import Classroom from '../models/Classroom.js';
import { LIMITS, assertId, toIdList, requireText, optionalText, parseBool, isEmail, normalizeEmail, searchRegex } from '../utils/validate.js';
import { schoolForRequest } from '../services/orgContext.js';
import { ensureTeacherThreads } from '../utils/classroomThreads.js';
import { placeStudent } from '../services/onboarding/rooms.js';
import { disconnectUser } from '../realtime/bus.js';
import { lockFirebaseUser } from '../config/firebase.js';
import { recordAudit, AUDIT_ACTIONS } from '../services/audit/index.js';
import { syncGuardianLinks, requireReason } from '../services/accounts/guardianLinks.js';
import { assertKeepsAnAdmin, announceAdminGrant } from '../services/accounts/adminGuards.js';

const USERS_LIST_MAX = 500;
const CLASSROOMS_LIST_MAX = 500;
const ADMIN_EDITABLE = ['displayName', 'role', 'gradeLevel', 'classroom', 'isActive', 'parentalMonitoringEnabled'];
const LINK_FIELDS = ['children', 'guardians'];
const BOOL_FIELDS = ['isActive', 'parentalMonitoringEnabled'];
const GRADE_MAX = 20;
// Fields whose change alters what a live socket may see (forces a reconnect).
const SESSION_FIELDS = ['role', 'isActive', 'classroom'];
// Roles an admin may grant when approving a self-signup (never admin via this path).
export const APPROVABLE_ROLES = Object.freeze(['parent', 'teacher', 'student']);
const SAFE_FIELDS = '-firebaseUid -pushSubscriptions -guardianHolds';

function parsePendingFlag(v) {
  if (v === undefined || v === '') return false;
  if (v === 'true') return true;
  if (v === 'false') return false;
  throw httpError(400, 'pending must be "true" or "false".');
}

function optionalQueryString(v, name) {
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw httpError(400, `${name} must be a single value.`);
  return v;
}

// GET /api/admin/users?role=&q=&pending=true - list/search users (search input is escaped; no raw RegExp).
export const listUsers = asyncHandler(async (req, res) => {
  const role = optionalQueryString(req.query.role, 'role');
  const q = optionalQueryString(req.query.q, 'q');
  if (role && !ROLES.includes(role)) throw httpError(400, 'Invalid role.');
  const pending = parsePendingFlag(req.query.pending);
  const rx = searchRegex(q);
  const filter = {
    pendingApproval: pending ? true : { $ne: true },
    ...(role ? { role } : {}),
    ...(rx ? { $or: [{ displayName: rx }, { email: rx }] } : {}),
  };
  const users = await User.find(filter).select(SAFE_FIELDS).sort({ displayName: 1 }).limit(USERS_LIST_MAX).lean();
  res.json({ users });
});

/** { children?, guardians? } id lists from a body (undefined when absent). */
const parseLinks = (b) => Object.fromEntries(LINK_FIELDS.filter((f) => b?.[f] !== undefined).map((f) => [f, toIdList(b[f], f)]));

/** A reason is required for admin grants and guardian link changes. */
const needsReason = (role, links) => role === 'admin' || Object.keys(links).length > 0;

// POST /api/admin/users { email, displayName, role, gradeLevel?, classroom?, children?, guardians?, reason? }
export const createUser = asyncHandler(async (req, res) => {
  const { gradeLevel, classroom } = req.body || {};
  const email = normalizeEmail(req.body?.email);
  const displayName = requireText(req.body?.displayName, 'displayName', LIMITS.DISPLAY_NAME_MAX);
  const role = req.body?.role;
  if (!isEmail(email)) throw httpError(400, 'A valid email is required.');
  if (!ROLES.includes(role)) throw httpError(400, 'Invalid role.');
  const links = parseLinks(req.body);
  const reason = needsReason(role, links) ? requireReason(req.body?.reason) : '';
  if (await User.exists({ email })) throw httpError(409, 'A user with that email already exists.');
  const school = await schoolForRequest(req);
  const doc = await User.create({
    email, displayName, role, school: school?._id,
    gradeLevel: optionalText(gradeLevel, 'gradeLevel', GRADE_MAX) || undefined,
    classroom: classroom ? assertId(classroom, 'classroom') : undefined,
  });
  await recordAudit(req, { action: AUDIT_ACTIONS.USER_CREATE, targetType: 'User', targetId: doc._id, reason, meta: { role } });
  if (role === 'admin') await announceAdminGrant(req, doc, reason);
  await syncGuardianLinks({ req, reason, source: 'admin' }, doc.toObject(), links);
  if (doc.classroom && role === 'student') {
    await placeStudent(doc._id, doc.classroom);
    await ensureTeacherThreads(doc.classroom);
  }
  res.status(201).json({ user: (await User.findById(doc._id)).toSafeJSON() });
});

function parseUserPatch(body) {
  const b = body || {};
  const patch = {};
  for (const f of ADMIN_EDITABLE.filter((k) => b[k] !== undefined)) {
    if (f === 'role' && !ROLES.includes(b.role)) throw httpError(400, 'Invalid role.');
    if (f === 'classroom') patch.classroom = b.classroom === null || b.classroom === '' ? null : assertId(b.classroom, 'classroom');
    else if (BOOL_FIELDS.includes(f)) patch[f] = parseBool(b[f], f);
    else if (f === 'displayName') patch[f] = requireText(b[f], f, LIMITS.DISPLAY_NAME_MAX);
    else if (f === 'gradeLevel') patch[f] = optionalText(b[f], f, GRADE_MAX);
    else patch[f] = b[f];
  }
  return patch;
}

async function syncClassroom(user, prevClassroom) {
  const nextClassroom = user.classroom ? String(user.classroom) : null;
  if (nextClassroom === prevClassroom || user.role !== 'student') return;
  if (nextClassroom) {
    await placeStudent(user._id, nextClassroom);
    await ensureTeacherThreads(nextClassroom);
  } else {
    await Classroom.updateMany({ students: user._id }, { $pull: { students: user._id } });
  }
}

async function auditPatch(req, user, before, patch, reason) {
  const fields = Object.keys(patch).join(',').slice(0, 64);
  await recordAudit(req, { action: AUDIT_ACTIONS.USER_UPDATE, targetType: 'User', targetId: user._id, reason, meta: { fields } });
  if (patch.role !== undefined && patch.role !== before.role) {
    await recordAudit(req, { action: AUDIT_ACTIONS.USER_ROLE_CHANGE, targetType: 'User', targetId: user._id, reason, meta: { from: before.role, to: patch.role } });
    if (patch.role === 'admin') await announceAdminGrant(req, user, reason);
  }
  if (patch.isActive === false && before.isActive !== false) {
    await recordAudit(req, { action: AUDIT_ACTIONS.USER_DEACTIVATE, targetType: 'User', targetId: user._id, reason });
    await lockFirebaseUser(user.firebaseUid);
  }
}

// PATCH /api/admin/users/:id - update role / relationships / active state.
export const updateUser = asyncHandler(async (req, res) => {
  const user = await User.findById(assertId(req.params.id, 'user id'));
  if (!user) throw httpError(404, 'User not found.');
  const patch = parseUserPatch(req.body);
  const links = parseLinks(req.body);
  const reason = needsReason(patch.role, links) ? requireReason(req.body?.reason) : optionalText(req.body?.reason, 'reason', 200) || '';
  await assertKeepsAnAdmin(req, user, patch);
  const before = { role: user.role, isActive: user.isActive };
  const prevClassroom = user.classroom ? String(user.classroom) : null;
  user.set(patch);
  await user.save();
  await syncGuardianLinks({ req, reason, source: 'admin' }, user.toObject(), links);
  if (SESSION_FIELDS.some((f) => patch[f] !== undefined)) disconnectUser(user._id);
  await syncClassroom(user, prevClassroom);
  await auditPatch(req, user, before, patch, reason);
  res.json({ user: (await User.findById(user._id)).toSafeJSON() });
});

// DELETE /api/admin/users/:id - soft delete (deactivate). Also rejects a pending self-signup.
export const deactivateUser = asyncHandler(async (req, res) => {
  const user = await User.findById(assertId(req.params.id, 'user id'));
  if (!user) throw httpError(404, 'User not found.');
  await assertKeepsAnAdmin(req, user, { isActive: false });
  await User.updateOne({ _id: user._id }, { $set: { isActive: false, pendingApproval: false } });
  disconnectUser(user._id);
  await recordAudit(req, { action: AUDIT_ACTIONS.USER_DEACTIVATE, targetType: 'User', targetId: user._id, meta: { pending: Boolean(user.pendingApproval) } });
  await lockFirebaseUser(user.firebaseUid);
  res.json({ ok: true });
});

// POST /api/admin/users/:id/approve { role } - activate a pending self-signup with a non-admin role.
export const approveUser = asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, 'user id');
  const role = req.body?.role;
  if (!APPROVABLE_ROLES.includes(role)) throw httpError(400, `role must be one of ${APPROVABLE_ROLES.join(', ')}.`);
  const user = await User.findOneAndUpdate(
    { _id: id, pendingApproval: true },
    { $set: { role, isActive: true, pendingApproval: false } },
    { new: true },
  );
  if (!user) throw httpError(404, 'No pending account with that id.');
  disconnectUser(user._id);
  await recordAudit(req, { action: AUDIT_ACTIONS.USER_APPROVE, targetType: 'User', targetId: user._id, meta: { role } });
  res.json({ user: user.toSafeJSON() });
});

// GET /api/admin/classrooms
export const listClassrooms = asyncHandler(async (_req, res) => {
  const classrooms = await Classroom.find().sort({ name: 1 }).limit(CLASSROOMS_LIST_MAX)
    .populate('teacher', 'displayName').populate('students', 'displayName gradeLevel').lean();
  res.json({ classrooms });
});
