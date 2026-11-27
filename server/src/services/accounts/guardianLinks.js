import User from '../../models/User.js';
import Conversation from '../../models/Conversation.js';
import { env } from '../../config/env.js';
import { httpError } from '../../utils/asyncHandler.js';
import { optionalText } from '../../utils/validate.js';
import { strandedParents } from '../../utils/messagingPolicy.js';
import { notifyMany } from '../../utils/notify.js';
import { disconnectUser } from '../../realtime/bus.js';
import { recordAudit, AUDIT_ACTIONS } from '../audit/index.js';
import { adminIdsForSchool, teacherIdsForStudent } from '../safetyService.js';
import { orgScope } from '../tenancy.js';

// Guardian <-> student links are always written on BOTH sides. Adding a guardian to a
// child who already has one notifies the existing guardians, the homeroom teacher(s)
// and all admins, and holds the new guardian's family view for GUARDIAN_LINK_HOLD_HOURS.
// Removing a link removes the parent from that child's groups (when no other child of
// theirs is in it) and from their DM with the child.
const REASON_MAX = 200;
const HOUR_MS = 60 * 60 * 1000;
const POLICY_FIELDS = 'role children guardians';
const idStr = (x) => String(x?._id ?? x);

/** Required free-text reason for manual guardian changes (400 when missing). */
export function requireReason(v) {
  const reason = optionalText(v, 'reason', REASON_MAX);
  if (!reason) throw httpError(400, 'A reason is required for guardian and role changes.');
  return reason;
}

export const holdUntil = (now = Date.now(), hours = env.guardianLinkHoldHours) => new Date(now + hours * HOUR_MS);

/** Active hold for this parent+child, or null (pure). */
export function activeHold(parent, childId, now = Date.now()) {
  const hold = (parent?.guardianHolds || []).find((h) => idStr(h.child) === idStr(childId));
  return hold && new Date(hold.until).getTime() > now ? hold : null;
}

async function announceLink(student, parent, existingGuardians, actor) {
  const [admins, teachers] = await Promise.all([adminIdsForSchool(student.school), teacherIdsForStudent(student)]);
  const title = 'A guardian was added to a student account';
  const body = `${parent.displayName} was linked as a guardian of ${student.displayName}${actor ? ` by ${actor.displayName}` : ''}. `
    + 'If this is unexpected, contact the school office right away.';
  const recipients = [...existingGuardians, ...teachers, ...admins].map(idStr).filter((id) => id !== idStr(parent));
  await notifyMany(recipients, { type: 'account', title, body, link: '/family', refModel: 'User', refId: student._id }, { forceEmail: true });
}

/**
 * Link parents to a student (both sides). Already-linked parents are skipped.
 * @param {object} ctx { req, reason, source: 'admin'|'import' }
 * @returns {Promise<string[]>} ids of newly linked parents
 */
export async function addGuardianLinks(ctx, studentId, parentIds) {
  const student = await User.findById(studentId).select('displayName school classroom guardians role').lean();
  if (!student || student.role !== 'student') throw httpError(404, 'Student not found.');
  // Parent and child must be in the same organization (never a link across tenants).
  const parents = await User.find({ _id: { $in: parentIds }, role: 'parent', ...orgScope(student.school) }).select('displayName children').lean();
  const existing = (student.guardians || []).map(idStr);
  const fresh = parents.filter((p) => !existing.includes(idStr(p)) || !(p.children || []).map(idStr).includes(idStr(student)));
  for (const parent of fresh) await linkOne(ctx, student, parent, existing);
  if (fresh.length) disconnectUser([student._id, ...fresh.map((p) => p._id)]);
  return fresh.map(idStr);
}

async function linkOne(ctx, student, parent, existing) {
  const others = existing.filter((id) => id !== idStr(parent));
  // A self-service link by parent code is always held, even for a first guardian: the code
  // could have been lost or photographed, so staff get the notice before chats open up.
  const held = others.length > 0 || ctx.source === 'code';
  const hold = held ? { $push: { guardianHolds: { child: student._id, until: holdUntil() } } } : {};
  await Promise.all([
    User.updateOne({ _id: student._id }, { $addToSet: { guardians: parent._id } }),
    User.updateOne({ _id: parent._id }, { $addToSet: { children: student._id }, ...hold }),
  ]);
  // A first-time link during a roster import is covered by the import's own audit row;
  // anything that adds a guardian to a child who already has one is audited and announced.
  if (ctx.source === 'import' && !others.length) return;
  await recordAudit(ctx.req, {
    action: AUDIT_ACTIONS.GUARDIAN_LINK, targetType: 'User', targetId: parent._id, studentIds: [student._id],
    reason: ctx.reason, meta: { source: ctx.source || 'admin', held },
  });
  await announceLink(student, parent, others, ctx.req?.user);
}

/** Remove the parent from groups with this student where they have no other child, and from their DM. */
async function pruneConversations(studentId, parentId) {
  const groups = await Conversation.find({ type: 'group', participants: { $all: [studentId, parentId] } }).select('participants').lean();
  for (const g of groups) {
    const people = await User.find({ _id: { $in: g.participants } }).select(POLICY_FIELDS).lean();
    const stranded = strandedParents(people);
    if (stranded.length) await Conversation.updateOne({ _id: g._id }, { $pull: { participants: { $in: stranded }, admins: { $in: stranded } } });
  }
  await Conversation.updateMany(
    { type: 'dm', participants: { $all: [studentId, parentId], $size: 2 } },
    { $pull: { participants: parentId } },
  );
}

/** Unlink parents from a student (both sides) and prune their access. */
export async function removeGuardianLinks(ctx, studentId, parentIds) {
  const ids = parentIds.map(idStr);
  if (!ids.length) return [];
  await Promise.all([
    User.updateOne({ _id: studentId }, { $pull: { guardians: { $in: ids } } }),
    User.updateMany({ _id: { $in: ids } }, { $pull: { children: studentId, guardianHolds: { child: studentId } } }),
  ]);
  for (const parentId of ids) {
    await pruneConversations(studentId, parentId);
    await recordAudit(ctx.req, {
      action: AUDIT_ACTIONS.GUARDIAN_UNLINK, targetType: 'User', targetId: parentId, studentIds: [studentId], reason: ctx.reason,
    });
  }
  disconnectUser([studentId, ...ids]);
  return ids;
}

const diff = (before, after) => ({
  added: after.filter((id) => !before.includes(id)),
  removed: before.filter((id) => !after.includes(id)),
});

/**
 * Apply an admin edit of `children` (parent) or `guardians` (student) as symmetric
 * link changes. Returns true when anything changed.
 */
export async function syncGuardianLinks(ctx, user, { children, guardians }) {
  const isParent = user.role === 'parent';
  const next = isParent ? children : guardians;
  if (next === undefined) return false;
  const { added, removed } = diff((isParent ? user.children : user.guardians || []).map(idStr), next.map(idStr));
  if (!added.length && !removed.length) return false;
  if (isParent) {
    for (const childId of added) await addGuardianLinks(ctx, childId, [user._id]);
    for (const childId of removed) await removeGuardianLinks(ctx, childId, [user._id]);
  } else if (user.role === 'student') {
    await addGuardianLinks(ctx, user._id, added);
    await removeGuardianLinks(ctx, user._id, removed);
  } else {
    throw httpError(400, 'Only parents have children and only students have guardians.');
  }
  return true;
}
