import crypto from 'node:crypto';
import User from '../../models/User.js';
import ParentCode from '../../models/ParentCode.js';
import { httpError } from '../../utils/asyncHandler.js';
import { lookupHash } from '../../utils/crypto.js';
import { idIn } from '../../utils/validate.js';
import { disconnectUser } from '../../realtime/bus.js';
import { recordAudit, AUDIT_ACTIONS } from '../audit/index.js';
import { classroomIdsFor } from '../channelService.js';
import { orgScope, isMember, sameSchool } from '../tenancy.js';
import Contact from '../../models/Contact.js';
import { addGuardianLinks } from './guardianLinks.js';
import { leaveOtherTenantChats } from '../messaging/detach.js';

// Parent access codes: the school hands a family a one-time code for their child (on paper,
// in a report-card envelope, by email from the SIS). A parent who signs themselves up and
// enters a valid code is approved automatically and linked to that child, so the admin
// approval queue only holds people nobody at the school vouched for. Codes are 12 characters
// from an unambiguous alphabet (~59 bits), single-use, expire, and are stored only as an HMAC.

export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'; // no 0/O, 1/I/L, U
export const CODE_LENGTH = 12;
export const CODE_TTL_DAYS = 14;
export const ISSUE_MAX = 200;
const LIST_MAX = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const HASH_CONTEXT = 'parent-code';
export const INVALID_CODE = 'That code did not work. Check it and try again, or ask your school for a new one.';
const REDEEM_REASON = 'Redeemed a school-issued parent access code';

/** "abcd-efgh jkmn" -> "ABCDEFGHJKMN", or null when it cannot be a code (pure). */
export function normalizeCode(raw) {
  if (typeof raw !== 'string' || raw.length > 40) return null;
  const code = raw.toUpperCase().replace(/[\s-]/g, '');
  if (code.length !== CODE_LENGTH) return null;
  return [...code].every((c) => CODE_ALPHABET.includes(c)) ? code : null;
}

/** "ABCDEFGHJKMN" -> "ABCD-EFGH-JKMN" (pure). */
export const formatCode = (code) => code.match(/.{1,4}/g).join('-');

export function generateCode() {
  return Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
}

const hashCode = (code) => lookupHash(HASH_CONTEXT, code);
const liveFilter = (codeHash) => ({ codeHash, usedAt: null, revokedAt: null, expiresAt: { $gt: new Date() } });

/** Mongo filter for the students this staff member may issue codes for. */
async function studentScope(user) {
  const base = { role: 'student', isActive: { $ne: false }, ...orgScope(user.school) };
  if (user.role === 'admin') return base;
  if (user.role !== 'teacher') throw httpError(403, 'Only school staff can manage parent codes.');
  return { ...base, classroom: { $in: await classroomIdsFor(user) } };
}

/** Students in scope with guardian counts and whether an unused code is outstanding (never the code). */
export async function listStudentsForCodes(user) {
  const students = await User.find(await studentScope(user))
    .select('displayName gradeLevel classroom guardians').populate('classroom', 'name')
    .sort({ displayName: 1 }).limit(LIST_MAX).lean();
  const active = await ParentCode.find({
    student: { $in: students.map((s) => s._id) }, usedAt: null, revokedAt: null, expiresAt: { $gt: new Date() },
  }).select('student expiresAt').lean();
  const byStudent = new Map(active.map((c) => [String(c.student), c.expiresAt]));
  return students.map((s) => ({
    _id: s._id,
    displayName: s.displayName,
    gradeLevel: s.gradeLevel || '',
    classroom: s.classroom ? { _id: s.classroom._id, name: s.classroom.name } : null,
    guardianCount: (s.guardians || []).length,
    activeCodeExpiresAt: byStudent.get(String(s._id)) || null,
  }));
}

/** Revoke a student's outstanding codes (an issued code replaces any earlier one). */
const revokeOutstanding = (studentIds, now) => ParentCode.updateMany(
  { student: { $in: studentIds }, usedAt: null, revokedAt: null },
  { $set: { revokedAt: now } },
);

/**
 * Issue one fresh code per student. Plaintext is returned exactly once.
 * @returns {Promise<Array<{ studentId, displayName, classroom, code, expiresAt }>>}
 */
export async function issueCodes(req, studentIds) {
  if (!studentIds.length) throw httpError(400, 'Choose at least one student.');
  if (studentIds.length > ISSUE_MAX) throw httpError(400, `At most ${ISSUE_MAX} students at a time.`);
  const students = await User.find({ ...(await studentScope(req.user)), _id: { $in: studentIds } })
    .select('displayName school classroom').populate('classroom', 'name').lean();
  if (students.length !== new Set(studentIds.map(String)).size) throw httpError(403, 'You can only create codes for your own students.');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + CODE_TTL_DAYS * DAY_MS);
  await revokeOutstanding(students.map((s) => s._id), now);
  const issued = [];
  for (const s of students) {
    const code = generateCode();
    await ParentCode.create({ codeHash: hashCode(code), student: s._id, school: s.school, createdBy: req.user._id, expiresAt });
    issued.push({ studentId: s._id, displayName: s.displayName, classroom: s.classroom?.name || '', code: formatCode(code), expiresAt });
  }
  await recordAudit(req, {
    action: AUDIT_ACTIONS.PARENT_CODE_ISSUE, targetType: 'User', studentIds: students.map((s) => s._id), meta: { count: students.length },
  });
  return issued;
}

/** Revoke a student's outstanding code(s) (e.g. a printed slip went missing). */
export async function revokeCodes(req, studentId) {
  const student = await User.findOne({ ...(await studentScope(req.user)), _id: studentId }).select('_id').lean();
  if (!student) throw httpError(404, 'Student not found.');
  const res = await revokeOutstanding([student._id], new Date());
  await recordAudit(req, { action: AUDIT_ACTIONS.PARENT_CODE_REVOKE, targetType: 'User', targetId: student._id, studentIds: [student._id] });
  return res.modifiedCount;
}

/**
 * Turn the redeeming account into an active parent of the student's organization:
 * a general (member) account joins that school as a parent; a legacy pending self-signup
 * is approved. Returns the kind of change ('converted' | 'activated' | null).
 */
async function activateParent(user, schoolId) {
  if (isMember(user)) {
    const res = await User.updateOne(
      { _id: user._id, role: 'member', platformRole: { $exists: false } },
      { $set: { role: 'parent', school: schoolId, isActive: true, pendingApproval: false } },
    );
    if (res.modifiedCount !== 1) throw httpError(409, 'Your account changed while joining. Please try again.');
    user.set?.({ role: 'parent', school: schoolId });
    return 'converted';
  }
  if (!user.pendingApproval) return null;
  const res = await User.updateOne(
    { _id: user._id, pendingApproval: true },
    { $set: { role: 'parent', isActive: true, pendingApproval: false } },
  );
  return res.modifiedCount === 1 ? 'activated' : null;
}

/** A redeem that failed part-way: give the code back and restore the account. Never throws. */
async function undoRedeem(codeHash, parentId, change) {
  try {
    await ParentCode.updateOne({ codeHash, usedBy: parentId }, { $set: { usedAt: null, usedBy: null } });
    if (change === 'activated') await User.updateOne({ _id: parentId }, { $set: { isActive: false, pendingApproval: true } });
    if (change === 'converted') await User.updateOne({ _id: parentId }, { $set: { role: 'member' }, $unset: { school: 1 } });
  } catch (err) {
    console.error('[parent-codes] could not undo a failed redeem:', err.name);
  }
}

/** Strict: the student must belong to an organization, and a parent must already be in that same one. */
async function loadLinkableStudent(studentId, parent) {
  const student = await User.findById(studentId).select('displayName school role isActive').lean();
  if (!student || student.role !== 'student' || student.isActive === false || !student.school) return null;
  if (!isMember(parent) && !sameSchool(parent.school, student.school)) return null;
  return student;
}

/** A converted member leaves the general tenant: their contact list no longer applies. */
const dropContacts = (userId) => Contact.deleteMany({ $or: [{ requester: userId }, { recipient: userId }] });

function assertMayRedeem(user) {
  if (user.role !== 'parent' && !isMember(user)) throw httpError(403, 'Parent access codes are for parent and guardian accounts.');
  if (user.platformRole === 'owner') throw httpError(403, 'The platform owner account cannot join an organization.');
}

/**
 * A parent (pending or active) or a general (member) account redeems a code: link to the
 * child; a member becomes a parent of the child's school and a pending self-signup is
 * approved. Errors never say which part of a code was wrong.
 * @returns {Promise<{ activated: boolean, converted: boolean, child: { _id, displayName } }>}
 */
export async function redeemCode(req, rawCode) {
  const parent = req.user;
  assertMayRedeem(parent);
  const code = normalizeCode(rawCode);
  if (!code) throw httpError(400, INVALID_CODE);
  const codeHash = hashCode(code);
  const found = await ParentCode.findOne(liveFilter(codeHash)).select('student').lean();
  const student = found && await loadLinkableStudent(found.student, parent);
  if (!student) throw httpError(400, INVALID_CODE);
  // Checked before using the code, so a family member who is already linked doesn't burn it.
  if (idIn(parent.children, student._id)) throw httpError(409, `You are already connected to ${student.displayName}.`);
  const claimed = await ParentCode.updateOne(liveFilter(codeHash), { $set: { usedAt: new Date(), usedBy: parent._id } });
  if (claimed.modifiedCount !== 1) throw httpError(400, INVALID_CODE); // lost a race for the same code
  let change = null;
  try {
    change = await activateParent(parent, student.school);
    await addGuardianLinks({ req, reason: REDEEM_REASON, source: 'code' }, student._id, [parent._id]);
  } catch (err) {
    await undoRedeem(codeHash, parent._id, change);
    throw err;
  }
  if (change === 'converted') {
    await dropContacts(parent._id);
    await leaveOtherTenantChats({ _id: parent._id, role: 'parent', school: student.school });
  }
  const activated = change !== null;
  const converted = change === 'converted';
  await recordAudit(req, {
    action: AUDIT_ACTIONS.PARENT_CODE_REDEEM, targetType: 'User', targetId: parent._id, studentIds: [student._id], meta: { activated, converted },
  });
  disconnectUser([parent._id]);
  return { activated, converted, child: { _id: student._id, displayName: student.displayName } };
}
