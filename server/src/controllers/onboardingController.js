import School from '../models/School.js';
import User from '../models/User.js';
import Classroom from '../models/Classroom.js';
import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import { assertId, toIdList, requireText, optionalText } from '../utils/validate.js';
import { ensureTeacherThreads } from '../utils/classroomThreads.js';
import { runOnboarding, importRoster } from '../services/onboarding/index.js';
import { validateOrg } from '../services/onboarding/validate.js';
import { placeStudent } from '../services/onboarding/rooms.js';
import { linkGuardian } from '../services/onboarding/people.js';
import { schoolForRequest } from '../services/orgContext.js';
import { setClassroomTeacher } from '../services/classroomTeacher.js';
import { disconnectUser } from '../realtime/bus.js';

const ROOM_NAME_MAX = 80;
const GRADE_MAX = 20;

// GET /api/admin/school
export const getSchool = asyncHandler(async (_req, res) => {
  res.json({ org: await School.findOne().lean() });
});

// POST /api/admin/school - create or update the organization record.
export const upsertSchool = asyncHandler(async (req, res) => {
  const existing = await School.findOne().lean();
  const fields = validateOrg(req.body, { partial: Boolean(existing) });
  const org = existing
    ? await School.findByIdAndUpdate(existing._id, { $set: fields }, { new: true }).lean()
    : (await School.create(fields)).toObject();
  // Attach any users who aren't linked to an organization yet.
  await User.updateMany({ $or: [{ school: { $exists: false } }, { school: null }] }, { $set: { school: org._id } });
  res.json({ org });
});

// POST /api/admin/onboarding
export const onboarding = asyncHandler(async (req, res) => {
  if (!req.body || typeof req.body !== 'object') throw httpError(400, 'Body must be an object.');
  res.json(await runOnboarding(req.user, req.body));
});

// POST /api/admin/roster/import { people }
export const rosterImport = asyncHandler(async (req, res) => {
  const school = await schoolForRequest(req);
  if (!school) throw httpError(400, 'Set up your organization first.');
  const { summary, errors } = await importRoster(school, { people: req.body?.people, classrooms: req.body?.classrooms });
  res.json({ summary, errors });
});

async function loadTeacher(id) {
  const teacher = await User.findOne({ _id: assertId(id, 'teacherId'), role: { $in: ['teacher', 'admin'] } }).select('_id').lean();
  if (!teacher) throw httpError(400, 'teacherId must be a teacher account.');
  return teacher;
}

async function assertStudents(ids) {
  if (!ids.length) return;
  const n = await User.countDocuments({ _id: { $in: ids }, role: 'student' });
  if (n !== ids.length) throw httpError(400, 'All studentIds must be student accounts.');
}

async function placeAll(studentIds, classroomId) {
  for (const sid of studentIds) await placeStudent(sid, classroomId);
}

// POST /api/admin/classrooms { name, gradeLevel, teacherId, studentIds }
export const createClassroom = asyncHandler(async (req, res) => {
  const name = requireText(req.body?.name, 'name', ROOM_NAME_MAX);
  const gradeLevel = requireText(String(req.body?.gradeLevel ?? ''), 'gradeLevel', GRADE_MAX);
  const teacher = await loadTeacher(req.body?.teacherId);
  const studentIds = toIdList(req.body?.studentIds, 'studentIds');
  await assertStudents(studentIds);
  const school = await schoolForRequest(req);
  const doc = await Classroom.create({ name, gradeLevel, teacher: teacher._id, school: school?._id, students: [] });
  await setClassroomTeacher({ _id: doc._id, teacher: teacher._id }, teacher._id);
  await placeAll(studentIds, doc._id);
  const threads = await ensureTeacherThreads(doc._id);
  res.status(201).json({ classroom: await Classroom.findById(doc._id).lean(), threads });
});

// PATCH /api/admin/classrooms/:id { name?, gradeLevel?, teacherId?, addStudentIds?, removeStudentIds? }
export const updateClassroom = asyncHandler(async (req, res) => {
  const room = await Classroom.findById(assertId(req.params.id, 'classroom id')).lean();
  if (!room) throw httpError(404, 'Classroom not found.');
  const name = req.body?.name === undefined ? undefined : requireText(req.body.name, 'name', ROOM_NAME_MAX);
  const gradeLevel = optionalText(req.body?.gradeLevel, 'gradeLevel', GRADE_MAX);
  const teacher = req.body?.teacherId === undefined ? null : await loadTeacher(req.body.teacherId);
  const addIds = toIdList(req.body?.addStudentIds, 'addStudentIds');
  const removeIds = toIdList(req.body?.removeStudentIds, 'removeStudentIds');
  await assertStudents(addIds);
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

// POST /api/admin/users/:id/guardians { guardianIds }
export const linkGuardians = asyncHandler(async (req, res) => {
  const student = await User.findById(assertId(req.params.id, 'user id')).lean();
  if (!student || student.role !== 'student') throw httpError(404, 'Student not found.');
  const guardianIds = toIdList(req.body?.guardianIds, 'guardianIds');
  if (!guardianIds.length) throw httpError(400, 'guardianIds is required.');
  const parents = await User.find({ _id: { $in: guardianIds }, role: 'parent' }).select('_id').lean();
  if (parents.length !== guardianIds.length) throw httpError(400, 'All guardianIds must be parent accounts.');
  await Promise.all(parents.map((p) => linkGuardian(student._id, p._id)));
  disconnectUser([student._id, ...parents.map((p) => p._id)]);
  const user = await User.findById(student._id).select('-firebaseUid -pushSubscriptions').lean();
  res.json({ user });
});
