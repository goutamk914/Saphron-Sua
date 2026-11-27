import Conversation from '../../models/Conversation.js';
import User from '../../models/User.js';
import { httpError } from '../../utils/asyncHandler.js';
import { assertId, idIn } from '../../utils/validate.js';
import { effectiveSettings } from '../../utils/settings.js';
import { canDirectMessage } from '../../utils/messagingPolicy.js';
import { PARTICIPANT_FIELDS } from './shape.js';
import { studentIdsForTeacher } from '../safetyScope.js';
import { isMember } from '../tenancy.js';
import { acceptedContactIds } from '../contacts/index.js';

export const POLICY_USER_FIELDS = 'displayName role platformRole school children guardianHolds guardians classroom isActive settings parentControls photoURL gradeLevel';
export const CHAT_TYPES = ['dm', 'group'];

export async function findConversation(id, { populate = true } = {}) {
  const query = Conversation.findById(assertId(id, 'conversation id'));
  const convo = await (populate ? query.populate('participants', PARTICIPANT_FIELDS) : query).lean();
  if (!convo) throw httpError(404, 'Conversation not found.');
  return convo;
}

export const isParticipant = (convo, userId) => idIn(convo.participants, userId);

/** A DM/group/broadcast the user participates in (channels use channelService). */
export async function loadMemberConversation(id, user) {
  const convo = await findConversation(id);
  if (convo.type === 'channel') throw httpError(400, 'Use /api/channels for channel posts.');
  if (!isParticipant(convo, user._id)) throw httpError(403, 'You are not part of this conversation.');
  return convo;
}

export const disabledOf = (user, school) => effectiveSettings(user, school).disabled;

/**
 * Extra policy context for a sender: under the school's default "own_classrooms" scope a
 * teacher may DM only students in their classrooms. Admins are unrestricted. A general
 * (member) account may message only its accepted contacts (read fresh on every call).
 * @returns {Promise<{ teacherStudentIds?: string[], contactIds?: string[] }>}
 */
export async function policyContextFor(user, school) {
  if (isMember(user)) return { contactIds: await acceptedContactIds(user._id) };
  if (user.role !== 'teacher' || (school?.staffStudentScope || 'own_classrooms') !== 'own_classrooms') return {};
  return { teacherStudentIds: await studentIdsForTeacher(user) };
}

/** Throws 403 unless `from` may DM `to` under school policy and parent controls. */
export function assertCanDirectMessage(from, to, school, extra = {}) {
  const res = canDirectMessage(from, to, { ...extra, fromDisabled: disabledOf(from, school), toDisabled: disabledOf(to, school) });
  if (!res.allowed) throw httpError(403, res.reason);
}

export async function loadPolicyUsers(ids) {
  return User.find({ _id: { $in: ids } }).select(POLICY_USER_FIELDS).lean();
}

export function disabledMap(users, school) {
  return Object.fromEntries(users.map((u) => [String(u._id), disabledOf(u, school)]));
}
