import Conversation, { CHANNEL_KINDS, POSTING_POLICIES } from '../models/Conversation.js';
import Message from '../models/Message.js';
import User, { ORG_ROLES } from '../models/User.js';
import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import { LIMITS, requireText, optionalText, toIdList, parseLimit, parseBefore, sameId } from '../utils/validate.js';
import { schoolForRequest } from '../services/orgContext.js';
import { classroomIdsFor, resolveAudienceIds, PTA_DEFAULT_ROLES, audienceIncludesStudents } from '../services/channelService.js';
import { recordAudit, AUDIT_ACTIONS } from '../services/audit/index.js';
import { listChannelsFor, loadReadableChannel } from '../services/channelAccess.js';
import { shapeConversation } from '../services/messaging/shape.js';
import { findConversation } from '../services/messaging/access.js';
import { sameSchool } from '../services/tenancy.js';
import { assertOrgClassrooms } from '../services/orgClassrooms.js';
import { fetchHistory } from '../services/messaging/history.js';
import { sendMessage } from '../services/messaging/send.js';
import { markConversationRead } from '../services/messaging/read.js';

function parseRoles(v) {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((r) => !ORG_ROLES.includes(r))) throw httpError(400, `audience.roles must be a subset of ${ORG_ROLES.join(', ')}.`);
  return [...new Set(v)];
}

function parseEnum(v, allowed, name) {
  if (v === undefined) return undefined;
  if (!allowed.includes(v)) throw httpError(400, `${name} must be one of ${allowed.join(', ')}.`);
  return v;
}

/** Validate a create/patch body. `partial` leaves absent fields undefined. */
function parseChannelInput(body, { partial }) {
  const b = body || {};
  const audience = b.audience === undefined ? {} : b.audience;
  if (typeof audience !== 'object' || Array.isArray(audience) || audience === null) throw httpError(400, 'audience must be an object.');
  const name = partial && b.name === undefined ? undefined : requireText(b.name, 'name', LIMITS.CHANNEL_NAME_MAX);
  const kind = parseEnum(b.kind, CHANNEL_KINDS, 'kind') ?? (partial ? undefined : 'announcement');
  return {
    name,
    description: optionalText(b.description, 'description', LIMITS.DESCRIPTION_MAX),
    kind,
    postingPolicy: parseEnum(b.postingPolicy, POSTING_POLICIES, 'postingPolicy'),
    managerIds: b.managerIds === undefined ? undefined : toIdList(b.managerIds, 'managerIds'),
    roles: parseRoles(audience.roles),
    classrooms: audience.classrooms === undefined ? undefined : toIdList(audience.classrooms, 'audience.classrooms'),
  };
}

async function assertMayManage(me, classrooms) {
  if (me.role === 'admin') {
    await assertOrgClassrooms(me, classrooms); // never another organization's classroom
    return;
  }
  if (me.role !== 'teacher') throw httpError(403, 'Only admins and teachers can manage channels.');
  const mine = await classroomIdsFor(me);
  if (!classrooms?.length || classrooms.some((c) => !mine.includes(c))) {
    throw httpError(403, 'Teachers may only create channels for their own classrooms.');
  }
}

const STAFF_ROLES = ['teacher', 'admin'];

/**
 * Managers must exist. For a teacher-managed channel whose audience includes students,
 * managers must be staff and the posting policy may not be "everyone" (no family-to-
 * other-families'-children channel). Admins may grant it deliberately.
 */
async function assertChannelSafety(me, { managerIds, postingPolicy, roles }) {
  const studentAudience = audienceIncludesStudents(roles);
  if (me.role !== 'admin' && studentAudience && postingPolicy === 'everyone') {
    throw httpError(403, 'Only an admin can let everyone post in a channel that students read.');
  }
  if (!managerIds?.length) return;
  const managers = await User.find({ _id: { $in: managerIds }, isActive: true, school: me.school }).select('role').lean();
  if (managers.length !== managerIds.length) throw httpError(400, 'One or more managers were not found.');
  if (me.role !== 'admin' && studentAudience && managers.some((m) => !STAFF_ROLES.includes(m.role))) {
    throw httpError(400, 'Managers of a channel that students read must be teachers or admins.');
  }
}

// GET /api/channels
export const listChannels = asyncHandler(async (req, res) => {
  res.json({ channels: await listChannelsFor(req.user) });
});

// POST /api/channels
export const createChannel = asyncHandler(async (req, res) => {
  const me = req.user;
  const input = parseChannelInput(req.body, { partial: false });
  await assertMayManage(me, input.classrooms);
  const isPta = input.kind === 'pta';
  const roles = input.roles || (isPta ? PTA_DEFAULT_ROLES : []);
  await assertChannelSafety(me, { managerIds: input.managerIds, postingPolicy: input.postingPolicy, roles });
  const school = await schoolForRequest(req);
  const doc = await Conversation.create({
    type: 'channel', school: school?._id, name: input.name, description: input.description || '', createdBy: me._id,
    participants: [], lastMessageAt: new Date(),
    channel: {
      kind: input.kind,
      postingPolicy: input.postingPolicy || (isPta ? 'managers' : 'admins'),
      managers: input.managerIds || [],
      audience: { roles: input.roles || (isPta ? PTA_DEFAULT_ROLES : []), classrooms: input.classrooms || [] },
    },
  });
  const convo = await findConversation(doc._id);
  res.status(201).json({ channel: shapeConversation(convo, me._id, { canPost: true }) });
});

function channelPatch(input) {
  const set = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.description !== undefined) set.description = input.description;
  if (input.kind !== undefined) set['channel.kind'] = input.kind;
  if (input.postingPolicy !== undefined) set['channel.postingPolicy'] = input.postingPolicy;
  if (input.managerIds !== undefined) set['channel.managers'] = input.managerIds;
  if (input.roles !== undefined) set['channel.audience.roles'] = input.roles;
  if (input.classrooms !== undefined) set['channel.audience.classrooms'] = input.classrooms;
  return set;
}

/** A channel filed under the caller's own organization (404 otherwise, so other orgs' ids are not confirmed). */
async function loadOwnOrgChannel(id, me) {
  const convo = await findConversation(id, { populate: false });
  if (convo.type !== 'channel' || !sameSchool(convo.school, me.school)) throw httpError(404, 'Channel not found.');
  return convo;
}

// PATCH /api/channels/:id
export const updateChannel = asyncHandler(async (req, res) => {
  const me = req.user;
  const convo = await loadOwnOrgChannel(req.params.id, me);
  const input = parseChannelInput(req.body, { partial: true });
  if (me.role !== 'admin') {
    if (!sameId(convo.createdBy, me._id)) throw httpError(403, 'Only the channel creator or an admin can edit this channel.');
    await assertMayManage(me, input.classrooms ?? (convo.channel?.audience?.classrooms || []).map(String));
  }
  await assertChannelSafety(me, {
    managerIds: input.managerIds,
    postingPolicy: input.postingPolicy ?? convo.channel?.postingPolicy,
    roles: input.roles ?? convo.channel?.audience?.roles,
  });
  await Conversation.updateOne({ _id: convo._id }, { $set: channelPatch(input) });
  const { convo: updated, canPost } = await loadReadableChannel(convo._id, me);
  res.json({ channel: shapeConversation(updated, me._id, { canPost }) });
});

// DELETE /api/channels/:id (admin)
export const deleteChannel = asyncHandler(async (req, res) => {
  const convo = await loadOwnOrgChannel(req.params.id, req.user);
  await Promise.all([Message.deleteMany({ conversation: convo._id }), Conversation.deleteOne({ _id: convo._id })]);
  await recordAudit(req, { action: AUDIT_ACTIONS.CHANNEL_DELETE, targetType: 'Conversation', targetId: convo._id });
  res.json({ ok: true });
});

// GET /api/channels/:id/posts?before=&limit=
export const listPosts = asyncHandler(async (req, res) => {
  const me = req.user;
  const { convo, canPost } = await loadReadableChannel(req.params.id, me);
  const page = await fetchHistory(convo._id, { before: parseBefore(req.query.before), limit: parseLimit(req.query.limit) });
  await markConversationRead(me, convo, {});
  res.json({ channel: shapeConversation({ ...convo, unread: {} }, me._id, { canPost }), posts: page.messages, hasMore: page.hasMore });
});

// POST /api/channels/:id/posts { body }
export const createPost = asyncHandler(async (req, res) => {
  const me = req.user;
  const body = requireText(req.body?.body, 'body', LIMITS.MESSAGE_BODY_MAX);
  const { convo, canPost } = await loadReadableChannel(req.params.id, me);
  if (!canPost) throw httpError(403, 'You cannot post in this channel.');
  const audienceIds = await resolveAudienceIds(convo);
  const post = await sendMessage({ sender: me, convo, body, audienceIds });
  res.status(201).json({ post });
});
