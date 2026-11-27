import Classroom from '../../models/Classroom.js';
import User from '../../models/User.js';
import { escapeRegExp } from '../../utils/validate.js';
import { setClassroomTeacher } from '../classroomTeacher.js';
import { orgScope } from '../tenancy.js';

const DEFAULT_GRADE = 'N/A';
const TEACHING_ROLES = ['teacher', 'admin'];
const key = (name) => name.trim().toLowerCase();
const idStr = (x) => String(x?._id ?? x);

/** Merge the classrooms list with classrooms named on people rows. */
export function collectRoomSpecs(roomRows, peopleRows) {
  const specs = new Map(roomRows.map(({ room }) => [key(room.name), { ...room }]));
  for (const { person: p } of peopleRows) {
    if (!p.classroom) continue;
    const k = key(p.classroom);
    const spec = specs.get(k) || { name: p.classroom, gradeLevel: '', teacherEmail: '' };
    const teacherEmail = spec.teacherEmail || (p.role === 'teacher' ? p.email : '');
    const gradeLevel = spec.gradeLevel || (p.role === 'student' ? p.grade : '');
    specs.set(k, { ...spec, teacherEmail, gradeLevel });
  }
  return specs;
}

async function resolveTeacher(email, byEmail, schoolId) {
  if (!email) return null;
  const user = byEmail.get(email) || await User.findOne({ email, ...orgScope(schoolId) }).lean();
  return user && TEACHING_ROLES.includes(user.role) ? user : null;
}

const findByName = (name, schoolId) => Classroom.findOne({
  name: new RegExp(`^${escapeRegExp(name.trim())}$`, 'i'),
  ...orgScope(schoolId),
}).lean();

async function upsertRoom(spec, teacher, schoolId) {
  const existing = await findByName(spec.name, schoolId);
  if (existing) {
    if (spec.gradeLevel) await Classroom.updateOne({ _id: existing._id }, { $set: { gradeLevel: spec.gradeLevel } });
    if (teacher) await setClassroomTeacher(existing, teacher._id);
    const set = { ...(teacher ? { teacher: teacher._id } : {}), ...(spec.gradeLevel ? { gradeLevel: spec.gradeLevel } : {}) };
    return { room: { ...existing, ...set }, created: false };
  }
  if (!teacher) return { error: `Classroom "${spec.name}" needs a teacher (teacherEmail of a teacher account).` };
  const doc = await Classroom.create({ name: spec.name, gradeLevel: spec.gradeLevel || DEFAULT_GRADE, teacher: teacher._id, school: schoolId, students: [] });
  return { room: doc.toObject(), created: true };
}

/** @returns {Promise<{ rooms: Map<string, object>, created: number, errors: string[] }>} */
export async function upsertClassrooms(specs, byEmail, schoolId) {
  const rooms = new Map();
  const errors = [];
  let created = 0;
  for (const [k, spec] of specs) {
    const teacher = await resolveTeacher(spec.teacherEmail, byEmail, schoolId);
    const res = await upsertRoom(spec, teacher, schoolId);
    if (res.error) {
      errors.push(res.error);
      continue;
    }
    created += res.created ? 1 : 0;
    rooms.set(k, res.room);
    if (res.created) await setClassroomTeacher({ _id: res.room._id, teacher: res.room.teacher }, res.room.teacher);
  }
  return { rooms, created, errors };
}

/** Move a student into a classroom (removing them from any previous one). */
export async function placeStudent(studentId, classroomId) {
  await Classroom.updateMany({ _id: { $ne: classroomId }, students: studentId }, { $pull: { students: studentId } });
  await Promise.all([
    Classroom.updateOne({ _id: classroomId }, { $addToSet: { students: studentId } }),
    User.updateOne({ _id: studentId }, { $set: { classroom: classroomId } }),
  ]);
}

/** Place student rows into their classrooms. @returns touched classroom ids + row errors */
export async function assignStudents(peopleRows, byEmail, rooms) {
  const touched = new Set([...rooms.values()].map((r) => idStr(r._id)));
  const errors = [];
  for (const { row, person: p } of peopleRows) {
    if (p.role !== 'student' || !p.classroom) continue;
    const room = rooms.get(key(p.classroom));
    const student = byEmail.get(p.email);
    if (!room) {
      errors.push({ row, message: `Classroom "${p.classroom}" could not be created.` });
    } else if (student?.role === 'student') {
      await placeStudent(student._id, room._id);
    }
  }
  return { touched: [...touched], errors };
}
