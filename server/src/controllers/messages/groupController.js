import Conversation from '../../models/Conversation.js';
import { asyncHandler, httpError } from '../../utils/asyncHandler.js';
import { LIMITS, requireText, optionalText, toIdList, idIn } from '../../utils/validate.js';
import { canCreateGroup, checkGroupMembers, checkGroupComposition, strandedParents } from '../../utils/messagingPolicy.js';
import { schoolForRequest } from '../../services/orgContext.js';
import { emitToUsers } from '../../realtime/bus.js';
import { notifyMany } from '../../utils/notify.js';
import { runInBackground } from '../../utils/background.js';
import { shapeConversation } from '../../services/messaging/shape.js';
import { findConversation, loadPolicyUsers, disabledMap, disabledOf, policyContextFor } from '../../services/messaging/access.js';
import { isMember } from '../../services/tenancy.js';
import { acceptedPairsAmong } from '../../services/contacts/index.js';

const idStr = (x) => String(x?._id ?? x);

/** Accepted contact pairs among the people (only needed, and only loaded, when a member is involved). */
const pairsFor = async (people) => (people.some(isMember) ? { acceptedPairs: await acceptedPairsAmong(people.map((p) => p._id)) } : {});

async function loadMembers(ids, me) {
  const others = ids.filter((id) => id !== idStr(me));
  const users = await loadPolicyUsers(others);
  if (users.length !== others.length) throw httpError(400, 'One or more members were not found.');
  return users;
}

function announce(convo, userIds, event) {
  for (const id of userIds) emitToUsers([id], event, { conversation: shapeConversation(convo, id) });
}

function notifyAdded(ids, me, convo) {
  if (!ids.length) return;
  runInBackground('notify', () => notifyMany(ids, {
    type: 'group', title: `${me.displayName} added you to ${convo.name}`, body: convo.description || '',
    link: `/messages/${idStr(convo)}`, refModel: 'Conversation', refId: convo._id,
  }));
}

// POST /api/messages/groups { name, memberIds, description? }
export const createGroup = asyncHandler(async (req, res) => {
  const me = req.user;
  const name = requireText(req.body?.name, 'name', LIMITS.GROUP_NAME_MAX);
  const description = optionalText(req.body?.description, 'description', LIMITS.DESCRIPTION_MAX) || '';
  const memberIds = toIdList(req.body?.memberIds, 'memberIds', LIMITS.GROUP_MEMBERS_MAX);
  const school = await schoolForRequest(req);
  const members = await loadMembers(memberIds, me);
  const verdict = canCreateGroup(me, members, {
    creatorDisabled: disabledOf(me, school), disabledById: disabledMap(members, school), ...(await policyContextFor(me, school)),
    ...(await pairsFor([me, ...members])),
  });
  if (!verdict.allowed) throw httpError(403, verdict.reason);
  const doc = await Conversation.create({
    type: 'group', name, description, school: school?._id, createdBy: me._id, admins: [me._id],
    participants: [me._id, ...members.map((m) => m._id)], lastMessageAt: new Date(),
  });
  const convo = await findConversation(doc._id);
  announce(convo, convo.participants.map(idStr), 'conversation:new');
  notifyAdded(members.map(idStr), me, convo);
  res.status(201).json({ conversation: shapeConversation(convo, me._id) });
});

async function loadOwnGroup(id, me) {
  const convo = await findConversation(id);
  if (convo.type !== 'group') throw httpError(404, 'Group not found.');
  if (!idIn(convo.participants, me._id)) throw httpError(403, 'You are not part of this group.');
  return convo;
}

const STAFF = ['teacher', 'admin'];

const studentDeparted = (convo, departedIds) =>
  convo.participants.some((p) => departedIds.includes(idStr(p)) && p.role === 'student');

/**
 * After a student departs, parents with no child left in the group are removed too
 * (`protectIds`, e.g. members being added right now, are never pruned - they are
 * judged by the composition check instead). Returns the settled people and ids.
 */
async function pruneStrandedParents(ids, protectIds = []) {
  const people = await loadPolicyUsers(ids);
  const pruned = strandedParents(people).filter((id) => !protectIds.includes(id));
  return { people: people.filter((p) => !pruned.includes(idStr(p))), finalIds: ids.filter((id) => !pruned.includes(id)), pruned };
}

/** Keep surviving admins; if none survive, promote a staff member (else anyone) still in the group. */
function nextAdmins(admins, finalIds, participants) {
  const kept = admins.map(idStr).filter((id) => finalIds.includes(id));
  if (kept.length) return kept;
  const remaining = participants.filter((p) => finalIds.includes(idStr(p)));
  const staffFirst = [...remaining].sort((a, b) => Number(STAFF.includes(b.role)) - Number(STAFF.includes(a.role)));
  return staffFirst.length ? [idStr(staffFirst[0])] : [];
}

async function assertNewcomers(me, added, disabledById, school, people) {
  if (!added.length) return;
  const extra = { ...(await policyContextFor(me, school)), ...(await pairsFor(people)) };
  const verdict = checkGroupMembers(me, await loadMembers(added, me), disabledById, extra);
  if (!verdict.allowed) throw httpError(403, verdict.reason);
}

/** Final membership for an edit: removals, stranded-parent pruning, additions; all re-checked. */
async function planMembership(me, convo, addIds, removeIds, school) {
  const current = convo.participants.map(idStr);
  const added = addIds.filter((id) => !current.includes(id));
  const removed = current.filter((id) => removeIds.includes(id));
  const proposed = [...current.filter((id) => !removeIds.includes(id)), ...added];
  if (proposed.length > LIMITS.GROUP_MEMBERS_MAX + 1) throw httpError(400, 'Group is too large.');
  const studentLeft = studentDeparted(convo, removed);
  if (!added.length && !studentLeft) return { added, finalIds: proposed };
  if (added.length) await loadMembers(added, me); // 400 when an id does not exist
  const settled = studentLeft
    ? await pruneStrandedParents(proposed, added)
    : { people: await loadPolicyUsers(proposed), finalIds: proposed };
  const disabledById = disabledMap(settled.people, school);
  await assertNewcomers(me, added, disabledById, school, settled.people);
  const composition = checkGroupComposition(settled.people, disabledById, await pairsFor(settled.people));
  if (!composition.allowed) throw httpError(403, composition.reason);
  return { added, finalIds: settled.finalIds };
}

// PATCH /api/messages/groups/:id { name?, description?, addMemberIds?, removeMemberIds? }
export const updateGroup = asyncHandler(async (req, res) => {
  const me = req.user;
  const convo = await loadOwnGroup(req.params.id, me);
  if (!idIn(convo.admins, me._id)) throw httpError(403, 'Only group admins can change this group.');
  const name = req.body?.name === undefined ? undefined : requireText(req.body.name, 'name', LIMITS.GROUP_NAME_MAX);
  const description = optionalText(req.body?.description, 'description', LIMITS.DESCRIPTION_MAX);
  const addIds = toIdList(req.body?.addMemberIds, 'addMemberIds', LIMITS.GROUP_MEMBERS_MAX);
  const removeIds = toIdList(req.body?.removeMemberIds, 'removeMemberIds', LIMITS.GROUP_MEMBERS_MAX);
  if (removeIds.includes(idStr(me))) throw httpError(400, 'Use /leave to leave a group.');
  const { added, finalIds } = await planMembership(me, convo, addIds, removeIds, await schoolForRequest(req));
  const $set = {
    participants: finalIds,
    admins: nextAdmins(convo.admins, finalIds, convo.participants),
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
  };
  await Conversation.updateOne({ _id: convo._id }, { $set });
  const updated = await findConversation(convo._id);
  announce(updated, [...new Set([...convo.participants.map(idStr), ...finalIds])], 'conversation:updated');
  notifyAdded(added, me, updated);
  res.json({ conversation: shapeConversation(updated, me._id) });
});

/** Membership after `me` leaves. Leaving is never refused; a failed re-check is only logged. */
async function membershipAfterLeave(convo, me, school) {
  const remaining = convo.participants.map(idStr).filter((id) => id !== idStr(me));
  if (me.role !== 'student') return remaining;
  const settled = await pruneStrandedParents(remaining);
  const verdict = checkGroupComposition(settled.people, disabledMap(settled.people, school));
  if (!verdict.allowed) console.warn(`[groups] ${idStr(convo)} still fails composition after leave: ${verdict.reason}`);
  return settled.finalIds;
}

// POST /api/messages/groups/:id/leave
export const leaveGroup = asyncHandler(async (req, res) => {
  const me = req.user;
  const convo = await loadOwnGroup(req.params.id, me);
  const finalIds = await membershipAfterLeave(convo, me, await schoolForRequest(req));
  const admins = nextAdmins(convo.admins.filter((id) => idStr(id) !== idStr(me)), finalIds, convo.participants);
  await Conversation.updateOne({ _id: convo._id }, { $set: { participants: finalIds, admins } });
  const updated = await findConversation(convo._id);
  const others = convo.participants.map(idStr).filter((id) => id !== idStr(me));
  announce(updated, others, 'conversation:updated');
  res.json({ ok: true });
});
