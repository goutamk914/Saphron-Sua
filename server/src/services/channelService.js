import Conversation from '../models/Conversation.js';
import Classroom from '../models/Classroom.js';
import User, { ORG_ROLES } from '../models/User.js';
import { idIn } from '../utils/validate.js';
import { orgScope } from './tenancy.js';

const idStr = (x) => String(x?._id ?? x);
const uniq = (ids) => [...new Set(ids.filter(Boolean).map(idStr))];

export const PTA_DEFAULT_ROLES = ['parent', 'teacher', 'student'];
export const CLASS_ROLES = ['student', 'parent', 'teacher'];

const STUDENT_SOURCE = { parent: (user) => user.children || [], student: (user) => [user._id] };

/** Classroom ids that put a user "in" a classroom (parents via their children). Any other role: none. */
export async function classroomIdsFor(user) {
  if (user.role === 'teacher') {
    const rooms = await Classroom.find({ teacher: user._id }).select('_id').lean();
    return uniq([...rooms.map((r) => r._id), ...(user.teachesClassrooms || [])]);
  }
  const source = STUDENT_SOURCE[user.role];
  if (!source) return [];
  const studentIds = source(user);
  const [rooms, students] = await Promise.all([
    Classroom.find({ students: { $in: studentIds } }).select('_id').lean(),
    User.find({ _id: { $in: studentIds } }).select('classroom').lean(),
  ]);
  return uniq([...rooms.map((r) => r._id), ...students.map((s) => s.classroom)]);
}

/** Pure audience check given the user's classroom ids. Admins see every channel of their org (checked by the caller). */
export function isInAudience(user, convo, myClassroomIds) {
  if (!ORG_ROLES.includes(user.role)) return false;
  if (user.role === 'admin') return true;
  const roles = convo.channel?.audience?.roles || [];
  const rooms = (convo.channel?.audience?.classrooms || []).map(idStr);
  if (roles.length && !roles.includes(user.role)) return false;
  return rooms.length === 0 || rooms.some((r) => myClassroomIds.includes(r));
}

/** Does a channel audience reach students? (no roles = everyone) */
export const audienceIncludesStudents = (roles) => !roles?.length || roles.includes('student');

const FAMILY_ROLES = ['student', 'parent'];

/**
 * Pure posting check. School admins may always post. Students and parents may post to an
 * audience that includes students only when explicitly listed as a manager (by an admin);
 * "everyone" never lets one family write to other families' children.
 */
export function canPostTo(user, convo, inAudience) {
  if (user.role === 'admin') return true;
  if (!inAudience) return false;
  const policy = convo.channel?.postingPolicy || 'admins';
  const isCreator = idStr(convo.createdBy) === idStr(user._id);
  const isManager = idIn(convo.channel?.managers, user._id);
  if (FAMILY_ROLES.includes(user.role) && audienceIncludesStudents(convo.channel?.audience?.roles)) return isManager;
  if (policy === 'admins') return isCreator;
  if (policy === 'managers') return isCreator || isManager;
  return true;
}

/** Rooms and their students, only inside the channel's own organization. */
async function studentIdsInRooms(roomIds, schoolId) {
  const org = orgScope(schoolId);
  const [rooms, assigned] = await Promise.all([
    Classroom.find({ _id: { $in: roomIds }, ...org }).select('students teacher').lean(),
    User.find({ classroom: { $in: roomIds }, role: 'student', ...org }).select('_id').lean(),
  ]);
  return { rooms, studentIds: uniq([...rooms.flatMap((r) => r.students || []), ...assigned.map((u) => u._id)]) };
}

async function classroomAudience(roomIds, roles, schoolId) {
  const org = orgScope(schoolId);
  const { rooms, studentIds } = await studentIdsInRooms(roomIds, schoolId);
  const students = await User.find({ _id: { $in: studentIds }, role: 'student', isActive: true, ...org }).select('guardians').lean();
  const teachers = roles.includes('teacher')
    ? await User.find({ _id: { $in: rooms.map((r) => r.teacher) }, isActive: true, ...org }).select('_id').lean() : [];
  // Parents count only when both sides of the guardian link agree.
  const parents = await User.find({
    role: 'parent', isActive: true, ...org,
    children: { $in: students.map((s) => s._id) }, _id: { $in: students.flatMap((s) => s.guardians || []) },
  }).select('_id children').lean();
  const admins = roles.includes('admin')
    ? await User.find({ role: 'admin', isActive: true, ...orgScope(schoolId) }).select('_id').lean() : [];
  return uniq([
    ...(roles.includes('student') ? students.map((s) => s._id) : []),
    ...teachers.map((t) => t._id),
    ...(roles.includes('parent') ? parents.map((p) => p._id) : []),
    ...admins.map((a) => a._id),
  ]);
}

/** Every active user id in a channel's audience (for unread + notifications). Only org roles, only the channel's org. */
export async function resolveAudienceIds(convo) {
  const audience = convo.channel?.audience || {};
  const roles = (audience.roles?.length ? audience.roles : ORG_ROLES).filter((r) => ORG_ROLES.includes(r));
  const rooms = audience.classrooms || [];
  if (rooms.length) return classroomAudience(rooms, roles, convo.school);
  const users = await User.find({ role: { $in: roles }, isActive: true, ...orgScope(convo.school) }).select('_id').lean();
  return uniq(users.map((u) => u._id));
}

/** Find or create the `class` channel for a classroom. */
export async function ensureClassChannel(classroom) {
  const existing = await Conversation.findOne({ type: 'channel', 'channel.kind': 'class', 'channel.audience.classrooms': classroom._id }).lean();
  if (existing) return { channel: existing, created: false };
  const doc = await Conversation.create({
    type: 'channel', school: classroom.school, name: `${classroom.name} class`, description: `Updates for ${classroom.name}`,
    createdBy: classroom.teacher, isSystem: true, participants: [], lastMessageAt: new Date(),
    channel: { kind: 'class', postingPolicy: 'managers', managers: [classroom.teacher], audience: { roles: CLASS_ROLES, classrooms: [classroom._id] } },
  });
  return { channel: doc.toObject(), created: true };
}

const SCHOOL_CHANNELS = {
  schoolAnnouncements: { kind: 'announcement', name: 'School announcements', description: 'Official news from the school.', postingPolicy: 'admins', roles: ORG_ROLES },
  pta: { kind: 'pta', name: 'PTA', description: 'Parent Teacher Association updates.', postingPolicy: 'managers', roles: PTA_DEFAULT_ROLES },
};

async function ensureSchoolChannel(spec, school, createdBy) {
  const exists = await Conversation.exists({ type: 'channel', isSystem: true, 'channel.kind': spec.kind, ...orgScope(school?._id) });
  if (exists) return false;
  await Conversation.create({
    type: 'channel', school: school?._id, name: spec.name, description: spec.description, createdBy, isSystem: true,
    participants: [], lastMessageAt: new Date(),
    channel: { kind: spec.kind, postingPolicy: spec.postingPolicy, managers: [], audience: { roles: [...spec.roles], classrooms: [] } },
  });
  return true;
}

/**
 * Default channels for onboarding. opts: { schoolAnnouncements, pta, classChannels } (all default true).
 * @returns {Promise<number>} channels created
 */
export async function ensureDefaultChannels(school, createdBy, classrooms, opts = {}) {
  const want = { schoolAnnouncements: true, pta: true, classChannels: true, ...opts };
  let created = 0;
  for (const key of ['schoolAnnouncements', 'pta']) {
    if (want[key] && await ensureSchoolChannel(SCHOOL_CHANNELS[key], school, createdBy)) created += 1;
  }
  if (want.classChannels) {
    for (const room of classrooms) {
      if ((await ensureClassChannel(room)).created) created += 1;
    }
  }
  return created;
}
