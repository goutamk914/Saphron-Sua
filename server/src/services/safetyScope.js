import Classroom from '../models/Classroom.js';
import User from '../models/User.js';

const idStr = (x) => String(x?._id ?? x);

/** Students a teacher is responsible for (enrolled in or assigned to their classrooms). */
export async function studentIdsForTeacher(teacher) {
  const rooms = await Classroom.find({ teacher: teacher._id }).select('_id students').lean();
  const roomIds = [...rooms.map((r) => r._id), ...(teacher.teachesClassrooms || [])];
  const assigned = await User.find({ classroom: { $in: roomIds }, role: 'student' }).select('_id').lean();
  return [...new Set([...rooms.flatMap((r) => r.students || []), ...assigned.map((u) => u._id)].map(idStr))];
}

/** Mongo filter restricting SafetyAlerts to what a teacher/admin may see. */
export async function alertScopeFilter(user) {
  // An adult never sees an alert raised about their own messages to a student.
  const notAboutMe = { subjectAdult: { $ne: user._id } };
  if (user.role === 'admin') {
    return user.school ? { $and: [{ $or: [{ school: user.school }, { school: null }] }, notAboutMe] } : notAboutMe;
  }
  if (user.role === 'teacher') return { $and: [{ student: { $in: await studentIdsForTeacher(user) } }, notAboutMe] };
  return { _id: null }; // nobody else sees alerts
}
