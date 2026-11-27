import School from '../models/School.js';
import User from '../models/User.js';
import Classroom from '../models/Classroom.js';
import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import { assertId, toIdList, requireText, optionalText } from '../utils/validate.js';
import { ensureTeacherThreads } from '../utils/classroomThreads.js';
import { runOnboarding, importRoster, withImportLock, orgForSetup, attachSetupAdmin } from '../services/onboarding/index.js';
import { validateOrg } from '../services/onboarding/validate.js';
import { placeStudent } from '../services/onboarding/rooms.js';
import { schoolForRequest } from '../services/orgContext.js';
import { setClassroomTeacher } from '../services/classroomTeacher.js';
import { addGuardianLinks, removeGuardianLinks, requireReason } from '../services/accounts/guardianLinks.js';
import { recordAudit, AUDIT_ACTIONS } from '../services/audit/index.js';
import { orgScope } from '../services/tenancy.js';

const ROOM_NAME_MAX = 80;
const GRADE_MAX = 20;

// GET /api/admin/school - the admin's own organization (null before setup).
export const getSchool = asyncHandler(async (req, res) => {
  res.json({ org: await schoolForRequest(req) });
});

// POST /api/admin/school - create or update the admin's organization record.
export const upsertSchool = asyncHandler(async (req, res) => {
  const existing = await orgForSetup(req.user);
  const fields = validateOrg(req.body, { partial: Boolean(existing) });
  const org = existing
    ? await School.findByIdAndUpdate(existing._id, { $set: fields }, { new: true }).lean()
    : (await School.create(fields)).toObject();
  // Only the admin doing the setup joins the organization; general accounts are never swept in.
  await attachSetupAdmin(req.user, org._id);
  await recordAudit(req, { action: AUDIT_ACTIONS.SCHOOL_UPDATE, targetType: 'School', targetId: org._id, meta: { fields: Object.keys(fields).length } });
  res.json({ org });
});

function parseAllowAdmins(v) {
  if (v === undefined) return false;
  if (typeof v !== 'boolean') throw httpError(400, 'allowAdmins must be a boolean.');
  return v;
}

/** Audit row for an import: row counts only, never names or emails. */
const auditImport = (req, action, summary, errors, allowAdmins) => recordAudit(req, {
  action, targetType: 'School', meta: { ...summary, errors: errors.length, allowAdmins },
});

// POST /api/admin/onboarding
export const onboarding = asyncHandler(async (req, res) => {
  if (!req.body || typeof req.body !== 'object') throw httpError(400, 'Body must be an object.');
  const allowAdmins = parseAllowAdmins(req.body.allowAdmins);
  const result = await withImportLock('onboarding', () => runOnboarding(req.user, req.body, { req, allowAdmins }));
  await auditImport(req, AUDIT_ACTIONS.ONBOARDING, result.summary, result.errors, allowAdmins);
  res.json(result);
});

// POST /api/admin/roster/import { people, classrooms?, allowAdmins? }
export const rosterImport = asyncHandler(async (req, res) => {
  const school = await schoolForRequest(req);
  if (!school) throw httpError(400, 'Set up your organization first.');
  const allowAdmins = parseAllowAdmins(req.body?.allowAdmins);
  const { summary, errors } = await withImportLock(school._id, () => importRoster(
    school, { people: req.body?.people, classrooms: req.body?.classrooms }, { req, allowAdmins },
  ));
  await auditImport(req, AUDIT_ACTIONS.ROSTER_IMPORT, summary, errors, allowAdmins);
  res.json({ summary, errors });
});

async function loadTeacher(id, admin) {
  const teacher = await User.findOne({ _id: assertId(id, 'teacherId'), role: { $in: ['teacher', 'admin'] }, ...orgScope(admin.school) }).select('_id').lean();
  if (!teacher) throw httpError(400, 'teacherId must be a teacher account.');
  return teacher;
}

async function assertStudents(ids, admin) {
  if (!ids.length) return;
  const n = await User.countDocuments({ _id: { $in: ids }, role: 'student', ...orgScope(admin.school) });
  if (n !== ids.length) throw httpError(400, 'All studentIds must be student accounts.');
}

async function placeAll(studentIds, classroomId) {
  for (const sid of studentIds) await placeStudent(sid, classroomId);
}

// POST /api/admin/classrooms { name, gradeLevel, teacherId, studentIds }
export const createClassroom = asyncHandler(async (req, res) => {
  const name = requireText(req.body?.name, 'name', ROOM_NAME_MAX);
  const gradeLevel = requireText(String(req.body?.gradeLevel ?? ''), 'gradeLevel', GRADE_MAX);
  const teacher = await loadTeacher(req.body?.teacherId, req.user);
  const studentIds = toIdList(req.body?.studentIds, 'studentIds');
  await assertStudents(studentIds, req.user);
  const school = await schoolForRequest(req);
  const doc = await Classroom.create({ name, gradeLevel, teacher: teacher._id, school: school?._id, students: [] });
  await setClassroomTeacher({ _id: doc._id, teacher: teacher._id }, teacher._id);
  await placeAll(studentIds, doc._id);
  const threads = await ensureTeacherThreads(doc._id);
  res.status(201).json({ classroom: await Classroom.findById(doc._id).lean(), threads });
});

// PATCH /api/admin/classrooms/:id { name?, gradeLevel?, teacherId?, addStudentIds?, removeStudentIds? }
export const updateClassroom = asyncHandler(async (req, res) => {
  const room = await Classroom.findOne({ _id: assertId(req.params.id, 'classroom id'), ...orgScope(req.user.school) }).lean();
  if (!room) throw httpError(404, 'Classroom not found.');
  const name = req.body?.name === undefined ? undefined : requireText(req.body.name, 'name', ROOM_NAME_MAX);
  const gradeLevel = optionalText(req.body?.gradeLevel, 'gradeLevel', GRADE_MAX);
  const teacher = req.body?.teacherId === undefined ? null : await loadTeacher(req.body.teacherId, req.user);
  const addIds = toIdList(req.body?.addStudentIds, 'addStudentIds');
  const removeIds = toIdList(req.body?.removeStudentIds, 'removeStudentIds');
  await assertStudents(addIds, req.user);
  const set = { ...(name ? { name } : {}), ...(gradeLevel ? { gradeLevel } : {}) };
  if (Object.keys(set).length) await Classroom.updateOne({ _id: room._id }, { $set: set });
  if (teacher) await setClassroomTeacher(room, teacher._id);
  await placeAll(addIds, room._id);
  if (removeIds.length) {
    await Classroom.updateOne({ _id: room._id }, { $pullAll: { students: removeIds } });
    await User.updateMany({ _id: { $in: removeIds }, classroom: room._id }, { $unset: { classroom: 1 } });
  }
  const threads = await ensureTeacherThreads(room._id);
  res.json({ classroom: await Classroom.findById(room._id).lean(), threads });
});

const SAFE_USER = '-firebaseUid -pushSubscriptions';

async function loadStudent(id, admin) {
  const student = await User.findOne({ _id: assertId(id, 'user id'), role: 'student', ...orgScope(admin.school) }).lean();
  if (!student) throw httpError(404, 'Student not found.');
  return student;
}

// POST /api/admin/users/:id/guardians { guardianIds, reason }
export const linkGuardians = asyncHandler(async (req, res) => {
  const student = await loadStudent(req.params.id, req.user);
  const guardianIds = toIdList(req.body?.guardianIds, 'guardianIds');
  if (!guardianIds.length) throw httpError(400, 'guardianIds is required.');
  const reason = requireReason(req.body?.reason);
  const parents = await User.countDocuments({ _id: { $in: guardianIds }, role: 'parent', ...orgScope(req.user.school) });
  if (parents !== guardianIds.length) throw httpError(400, 'All guardianIds must be parent accounts.');
  await addGuardianLinks({ req, reason, source: 'admin' }, student._id, guardianIds);
  res.json({ user: await User.findById(student._id).select(SAFE_USER).lean() });
});

// DELETE /api/admin/users/:id/guardians/:parentId { reason } (reason may also be ?reason=)
export const unlinkGuardian = asyncHandler(async (req, res) => {
  const student = await loadStudent(req.params.id, req.user);
  const parentId = assertId(req.params.parentId, 'parentId');
  const reason = requireReason(req.body?.reason ?? req.query.reason);
  const linked = (student.guardians || []).map(String).includes(parentId)
    || await User.exists({ _id: parentId, children: student._id });
  if (!linked) throw httpError(404, 'That parent is not linked to this student.');
  await removeGuardianLinks({ req, reason }, student._id, [parentId]);
  res.json({ user: await User.findById(student._id).select(SAFE_USER).lean() });
});
