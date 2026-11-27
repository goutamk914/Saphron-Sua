import Conversation from '../../models/Conversation.js';
import Message from '../../models/Message.js';
import User from '../../models/User.js';
import { asyncHandler, httpError } from '../../utils/asyncHandler.js';
import { LIMITS, assertId, requireText, optionalText, parseLimit, parseBefore, parseBool } from '../../utils/validate.js';
import { schoolForRequest, effectiveForRequest } from '../../services/orgContext.js';
import { emitToUsers } from '../../realtime/bus.js';
import { shapeConversation, shapeMessage, PARTICIPANT_FIELDS } from '../../services/messaging/shape.js';
import { findConversation, loadMemberConversation, assertCanDirectMessage, POLICY_USER_FIELDS, isParticipant, policyContextFor } from '../../services/messaging/access.js';
import { recordAudit, AUDIT_ACTIONS } from '../../services/audit/index.js';
import { sendMessage } from '../../services/messaging/send.js';
import { markConversationRead } from '../../services/messaging/read.js';
import { fetchHistory } from '../../services/messaging/history.js';
import { listChannelsFor, channelAccess } from '../../services/channelAccess.js';
import { isMember, sameSchool, oneTenant } from '../../services/tenancy.js';
import { acceptedPairsAmong } from '../../services/contacts/index.js';
import { OTHER_TENANT_REASON, canDirectMessage, membersAllConnected } from '../../utils/messagingPolicy.js';

const LIST_MAX = 200;
const DEFAULT_TYPES = ['dm', 'group', 'broadcast'];
const ALLOWED_TYPES = ['dm', 'group', 'broadcast', 'channel'];
const STAFF = ['teacher', 'admin'];
const ACCESS_REASON_MIN = 10;
const ACCESS_REASON_MAX = 200;

/** Break-glass reason for an admin opening a conversation they are not in (?reason= or X-Access-Reason). */
function accessReason(req) {
  const raw = req.query.reason ?? req.get('x-access-reason');
  if (typeof raw !== 'string' || raw.trim().length < ACCESS_REASON_MIN) {
    throw httpError(400, `Opening a conversation you are not part of needs a reason (at least ${ACCESS_REASON_MIN} characters).`, { reasonRequired: true });
  }
  return raw.trim().slice(0, ACCESS_REASON_MAX);
}

async function auditAdminRead(req, convo) {
  const reason = accessReason(req);
  const studentIds = (convo.participants || []).filter((p) => p.role === 'student').map((p) => p._id);
  await recordAudit(req, { action: AUDIT_ACTIONS.ADMIN_CONVERSATION_READ, targetType: 'Conversation', targetId: convo._id, studentIds, reason });
}

function parseTypes(raw) {
  if (!raw) return DEFAULT_TYPES;
  const types = String(raw).split(',').map((t) => t.trim()).filter(Boolean);
  const bad = types.find((t) => !ALLOWED_TYPES.includes(t));
  if (bad) throw httpError(400, `Unknown conversation type: ${bad}`);
  return types;
}

// GET /api/messages/conversations?type=dm,group
export const listConversations = asyncHandler(async (req, res) => {
  const me = req.user;
  const types = parseTypes(req.query.type);
  const chatTypes = types.filter((t) => t !== 'channel');
  const [chats, channels] = await Promise.all([
    chatTypes.length
      ? Conversation.find({ participants: me._id, type: { $in: chatTypes } }).sort({ lastMessageAt: -1 }).limit(LIST_MAX)
        .populate('participants', PARTICIPANT_FIELDS).lean()
      : [],
    types.includes('channel') ? listChannelsFor(me) : [],
  ]);
  const shaped = [...chats.map((c) => shapeConversation(c, me._id, { canPost: c.type !== 'broadcast' || STAFF.includes(me.role) })), ...channels]
    .sort((a, b) => new Date(b.lastMessageAt) - new Date(a.lastMessageAt));
  res.json({ conversations: shaped });
});

// GET /api/messages/conversations/:id?before=&limit=
export const getConversation = asyncHandler(async (req, res) => {
  const me = req.user;
  const convo = await findConversation(req.params.id);
  if (convo.type === 'channel') throw httpError(400, 'Use /api/channels/:id/posts for channels.');
  const member = isParticipant(convo, me._id);
  // Break-glass reads: an org admin, and only for a conversation filed under their own organization.
  if (!member && (me.role !== 'admin' || !sameSchool(convo.school, me.school))) throw httpError(403, 'You are not part of this conversation.');
  if (!member) await auditAdminRead(req, convo);
  const page = await fetchHistory(convo._id, { before: parseBefore(req.query.before), limit: parseLimit(req.query.limit), viewer: me });
  if (member) await markConversationRead(me, convo, (await effectiveForRequest(req)).values);
  res.json({ conversation: shapeConversation({ ...convo, unread: {} }, me._id), ...page });
});

async function findOrCreateDm(me, recipient) {
  const existing = await Conversation.findOne({ type: 'dm', participants: { $all: [me._id, recipient._id], $size: 2 } }).lean();
  if (existing) return { convo: existing, created: false };
  // Filed under the sender's tenant (the policy check above guarantees it is the recipient's too); null for members.
  const school = isMember(me) ? null : me.school;
  const doc = await Conversation.create({ type: 'dm', participants: [me._id, recipient._id], createdBy: me._id, school });
  return { convo: doc.toObject(), created: true };
}

// POST /api/messages/conversations { recipientId, body? }
export const startConversation = asyncHandler(async (req, res) => {
  const me = req.user;
  const recipientId = assertId(req.body?.recipientId, 'recipientId');
  const body = req.body?.body === undefined || req.body.body === '' ? undefined : requireText(req.body.body, 'body', LIMITS.MESSAGE_BODY_MAX);
  const recipient = await User.findById(recipientId).select(POLICY_USER_FIELDS).lean();
  if (!recipient) throw httpError(404, 'Recipient not found.');
  const school = await schoolForRequest(req);
  assertCanDirectMessage(me, recipient, school, await policyContextFor(me, school));
  const { convo, created } = await findOrCreateDm(me, recipient);
  const populated = await findConversation(convo._id);
  if (created) emitToUsers([recipient._id], 'conversation:new', { conversation: shapeConversation(populated, recipient._id) });
  const message = body ? await sendMessage({ sender: me, convo, body }) : undefined;
  res.status(201).json({ conversationId: String(convo._id), conversation: shapeConversation(populated, me._id), ...(message ? { message } : {}) });
});

/**
 * Every send re-checks the tenant wall; a members' group also needs every pair of members to
 * still be accepted contacts (a removal or a block anywhere in the group pauses it).
 */
async function assertGroupSend(me, convo) {
  const people = await User.find({ _id: { $in: convo.participants.map((p) => p._id) } }).select('role school').lean();
  if (!oneTenant(people)) throw httpError(403, OTHER_TENANT_REASON);
  if (!isMember(me)) return;
  const connected = membersAllConnected(people, await acceptedPairsAmong(people.map((p) => p._id)));
  if (!connected.allowed) throw httpError(403, connected.reason);
}

async function assertMayPost(me, convo, school) {
  if (convo.type === 'broadcast' && !STAFF.includes(me.role)) {
    throw httpError(403, 'Only staff may post in class announcements.');
  }
  if (convo.type === 'group') return assertGroupSend(me, convo);
  if (convo.type !== 'dm') return;
  const other = convo.participants.find((p) => String(p._id) !== String(me._id));
  if (!other) return;
  const recipient = await User.findById(other._id).select(POLICY_USER_FIELDS).lean();
  if (!recipient) return;
  // A system teacher<->student thread skips only the settings/scope checks, never the tenant or family rules.
  if (convo.isSystem) {
    const res = canDirectMessage(me, recipient, {});
    if (!res.allowed) throw httpError(403, res.reason);
    return;
  }
  assertCanDirectMessage(me, recipient, school, await policyContextFor(me, school));
}

// POST /api/messages/conversations/:id/messages { body, clientId? }
export const postMessage = asyncHandler(async (req, res) => {
  const me = req.user;
  const body = requireText(req.body?.body, 'body', LIMITS.MESSAGE_BODY_MAX);
  const clientId = optionalText(req.body?.clientId, 'clientId', LIMITS.CLIENT_ID_MAX) || undefined;
  const convo = await loadMemberConversation(req.params.id, me);
  if (clientId) {
    const dup = await Message.findOne({ conversation: convo._id, sender: me._id, clientId }).populate('sender', 'displayName role').lean();
    if (dup) return res.status(201).json({ message: shapeMessage(dup) });
  }
  await assertMayPost(me, convo, await schoolForRequest(req));
  const message = await sendMessage({ sender: me, convo, body, clientId });
  return res.status(201).json({ message });
});

// POST /api/messages/conversations/:id/read
export const markRead = asyncHandler(async (req, res) => {
  const convo = await loadMemberConversation(req.params.id, req.user);
  await markConversationRead(req.user, convo, (await effectiveForRequest(req)).values);
  res.json({ ok: true });
});

// POST /api/messages/conversations/:id/mute { muted }
export const muteConversation = asyncHandler(async (req, res) => {
  const muted = parseBool(req.body?.muted, 'muted');
  const convo = await findConversation(req.params.id, { populate: false });
  const allowed = convo.type === 'channel'
    ? (await channelAccess(req.user, convo)).inAudience
    : isParticipant(convo, req.user._id);
  if (!allowed) throw httpError(403, 'You are not part of this conversation.');
  const op = muted ? { $addToSet: { mutedBy: req.user._id } } : { $pull: { mutedBy: req.user._id } };
  await Conversation.updateOne({ _id: convo._id }, op);
  res.json({ ok: true });
});
