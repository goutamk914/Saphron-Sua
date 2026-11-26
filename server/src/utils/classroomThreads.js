import Classroom from '../models/Classroom.js';
import Conversation from '../models/Conversation.js';
import User from '../models/User.js';

const idStr = (x) => String(x?._id ?? x);

async function studentIdsOf(classroom) {
  const assigned = await User.find({ classroom: classroom._id, role: 'student', isActive: true }).select('_id').lean();
  return [...new Set([...(classroom.students || []), ...assigned.map((u) => u._id)].map(idStr))];
}

/**
 * Every student in the classroom gets an (empty) DM with the classroom teacher.
 * Idempotent. @returns {Promise<number>} threads created
 */
export async function ensureTeacherThreads(classroomId) {
  if (!classroomId) return 0;
  const classroom = await Classroom.findById(classroomId).lean();
  if (!classroom?.teacher) return 0;
  const teacherId = idStr(classroom.teacher);
  const students = (await studentIdsOf(classroom)).filter((sid) => sid !== teacherId);
  if (!students.length) return 0;
  // One query for existing threads, one insert for the missing ones (imports can touch thousands).
  const existing = await Conversation.find({ type: 'dm', participants: { $all: [classroom.teacher], $size: 2, $in: students } })
    .select('participants').lean();
  const have = new Set(existing.flatMap((c) => c.participants.map(idStr)));
  const missing = students.filter((sid) => !have.has(sid));
  if (!missing.length) return 0;
  await Conversation.insertMany(missing.map((sid) => ({
    type: 'dm', participants: [classroom.teacher, sid], isSystem: true, createdBy: classroom.teacher,
    school: classroom.school, lastMessageAt: new Date(), lastMessagePreview: '',
  })));
  return missing.length;
}
