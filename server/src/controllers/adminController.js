import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import User, { ROLES } from '../models/User.js';
import Classroom from '../models/Classroom.js';
import Ticket from '../models/Ticket.js';
import Event from '../models/Event.js';
import Survey from '../models/Survey.js';
import SafetyAlert from '../models/SafetyAlert.js';
import { LIMITS, assertId, toIdList, requireText, optionalText, parseBool, isEmail, normalizeEmail, searchRegex } from '../utils/validate.js';
import { schoolForRequest } from '../services/orgContext.js';
import { ensureTeacherThreads } from '../utils/classroomThreads.js';
import { placeStudent } from '../services/onboarding/rooms.js';
import { disconnectUser } from '../realtime/bus.js';

const USERS_LIST_MAX = 500;
const ADMIN_EDITABLE = ['displayName', 'role', 'gradeLevel', 'classroom', 'children', 'guardians', 'isActive', 'parentalMonitoringEnabled'];
const BOOL_FIELDS = ['isActive', 'parentalMonitoringEnabled'];
const GRADE_MAX = 20;
// Fields whose change alters what a live socket may see (forces a reconnect).
const SESSION_FIELDS = ['role', 'isActive', 'children', 'guardians', 'classroom'];
// Roles an admin may grant when approving a self-signup (never admin via this path).
export const APPROVABLE_ROLES = Object.freeze(['parent', 'teacher', 'student']);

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
// Pending self-signups are listed only with pending=true.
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
  const users = await User.find(filter).select('-firebaseUid -pushSubscriptions').sort({ displayName: 1 }).limit(USERS_LIST_MAX).lean();
  res.json({ users });
});

// POST /api/admin/users - provision a user (assign role).
export const createUser = asyncHandler(async (req, res) => {
  const { gradeLevel, classroom } = req.body || {};
  const email = normalizeEmail(req.body?.email);
  const displayName = requireText(req.body?.displayName, 'displayName', LIMITS.DISPLAY_NAME_MAX);
  const role = req.body?.role;
  if (!isEmail(email)) throw httpError(400, 'A valid email is required.');
  if (!ROLES.includes(role)) throw httpError(400, 'Invalid role.');
  if (await User.exists({ email })) throw httpError(409, 'A user with that email already exists.');
  const school = await schoolForRequest(req);
  const doc = await User.create({
    email, displayName, role, school: school?._id,
    gradeLevel: optionalText(gradeLevel, 'gradeLevel', GRADE_MAX) || undefined,
    classroom: classroom ? assertId(classroom, 'classroom') : undefined,
    children: toIdList(req.body?.children, 'children'),
    guardians: toIdList(req.body?.guardians, 'guardians'),
  });
  if (doc.classroom && role === 'student') {
    await placeStudent(doc._id, doc.classroom);
    await ensureTeacherThreads(doc.classroom);
  }
  res.status(201).json({ user: doc.toSafeJSON() });
});

function parseUserPatch(body) {
  const b = body || {};
  const patch = {};
  for (const f of ADMIN_EDITABLE.filter((k) => b[k] !== undefined)) {
    if (f === 'role' && !ROLES.includes(b.role)) throw httpError(400, 'Invalid role.');
    if (f === 'classroom') patch.classroom = b.classroom === null || b.classroom === '' ? null : assertId(b.classroom, 'classroom');
    else if (f === 'children' || f === 'guardians') patch[f] = toIdList(b[f], f);
    else if (BOOL_FIELDS.includes(f)) patch[f] = parseBool(b[f], f);
    else if (f === 'displayName') patch[f] = requireText(b[f], f, LIMITS.DISPLAY_NAME_MAX);
    else if (f === 'gradeLevel') patch[f] = optionalText(b[f], f, GRADE_MAX);
    else patch[f] = b[f];
  }
  return patch;
}

// PATCH /api/admin/users/:id - update role / relationships / active state.
export const updateUser = asyncHandler(async (req, res) => {
  const user = await User.findById(assertId(req.params.id, 'user id'));
  if (!user) throw httpError(404, 'User not found.');
  const patch = parseUserPatch(req.body);
  const prevClassroom = user.classroom ? String(user.classroom) : null;
  user.set(patch);
  await user.save();
  if (SESSION_FIELDS.some((f) => patch[f] !== undefined)) disconnectUser(user._id);
  const nextClassroom = user.classroom ? String(user.classroom) : null;
  if (nextClassroom !== prevClassroom && user.role === 'student') {
    if (nextClassroom) {
      await placeStudent(user._id, nextClassroom);
      await ensureTeacherThreads(nextClassroom);
    } else {
      await Classroom.updateMany({ students: user._id }, { $pull: { students: user._id } });
    }
  }
  res.json({ user: user.toSafeJSON() });
});

// DELETE /api/admin/users/:id - soft delete (deactivate). Also rejects a pending self-signup.
export const deactivateUser = asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, 'user id');
  const result = await User.updateOne({ _id: id }, { $set: { isActive: false, pendingApproval: false } });
  if (!result.matchedCount) throw httpError(404, 'User not found.');
  disconnectUser(id);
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
  res.json({ user: user.toSafeJSON() });
});

// GET /api/admin/classrooms
export const listClassrooms = asyncHandler(async (_req, res) => {
  const classrooms = await Classroom.find().populate('teacher', 'displayName').populate('students', 'displayName gradeLevel').lean();
  res.json({ classrooms });
});

// GET /api/admin/analytics - school-wide metrics for the dashboard.
export const getAnalytics = asyncHandler(async (_req, res) => {
  const [usersByRole, ticketsByStatus, ticketAgg, eventParticipation, surveyStats, flaggedMessages] = await Promise.all([
    User.aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }]),
    Ticket.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Ticket.aggregate([
      { $match: { status: 'resolved', resolvedAt: { $ne: null } } },
      { $project: { hours: { $divide: [{ $subtract: ['$resolvedAt', '$createdAt'] }, 3600000] } } },
      { $group: { _id: null, avgHours: { $avg: '$hours' }, count: { $sum: 1 } } },
    ]),
    Event.aggregate([
      { $project: { title: 1, going: { $size: { $filter: { input: '$rsvps', cond: { $eq: ['$$this.status', 'going'] } } } } } },
      { $sort: { going: -1 } },
      { $limit: 5 },
    ]),
    Survey.aggregate([{ $project: { title: 1, responses: { $size: '$responses' }, status: 1 } }, { $sort: { responses: -1 } }, { $limit: 5 }]),
    SafetyAlert.countDocuments({ status: 'open' }),
  ]);

  res.json({
    usersByRole: Object.fromEntries(usersByRole.map((r) => [r._id, r.count])),
    ticketsByStatus: Object.fromEntries(ticketsByStatus.map((r) => [r._id, r.count])),
    avgResolutionHours: ticketAgg[0]?.avgHours ? +ticketAgg[0].avgHours.toFixed(1) : null,
    resolvedCount: ticketAgg[0]?.count || 0,
    topEvents: eventParticipation,
    topSurveys: surveyStats,
    flaggedMessages,
  });
});
