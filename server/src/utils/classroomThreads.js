import Classroom from '../models/Classroom.js';
import Conversation from '../models/Conversation.js';
import User from '../models/User.js';

const idStr = (x) => String(x?._id ?? x);

async function studentIdsOf(classroom) {
  const assigned = await User.find({ classroom: classroom._id, role: 'student', isActive: true }).select('_id').lean();
  return [...new Set([...(classroom.students || []), ...assigned.map((u) => u._id)].map(idStr))];
}

async function ensureThread(teacherId, studentId, schoolId) {
  const existing = await Conversation.exists({ type: 'dm', participants: { $all: [teacherId, studentId], $size: 2 } });
  if (existing) return false;
  await Conversation.create({
    type: 'dm', participants: [teacherId, studentId], isSystem: true, createdBy: teacherId,
    school: schoolId, lastMessageAt: new Date(), lastMessagePreview: '',
  });
  return true;
}

/**
 * Every student in the classroom gets an (empty) DM with the classroom teacher.
 * Idempotent. @returns {Promise<number>} threads created
 */
export async function ensureTeacherThreads(classroomId) {
  if (!classroomId) return 0;
  const classroom = await Classroom.findById(classroomId).lean();
  if (!classroom?.teacher) return 0;
  const students = await studentIdsOf(classroom);
  let created = 0;
  for (const sid of students) {
    if (sid !== idStr(classroom.teacher) && await ensureThread(classroom.teacher, sid, classroom.school)) created += 1;
  }
  return created;
}
