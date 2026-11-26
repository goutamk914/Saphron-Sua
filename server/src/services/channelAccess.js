import Conversation from '../models/Conversation.js';
import { httpError } from '../utils/asyncHandler.js';
import { classroomIdsFor, isInAudience, canPostTo } from './channelService.js';
import { shapeConversation, PARTICIPANT_FIELDS } from './messaging/shape.js';
import { findConversation } from './messaging/access.js';

const CHANNELS_MAX = 500;
const schoolScope = (schoolId) => (schoolId ? { $or: [{ school: schoolId }, { school: null }] } : {});

/** { inAudience, canPost } for a channel conversation. */
export async function channelAccess(user, convo, myRooms) {
  const rooms = myRooms || await classroomIdsFor(user);
  const inAudience = isInAudience(user, convo, rooms);
  return { inAudience, canPost: canPostTo(user, convo, inAudience) };
}

/** Channels whose audience includes the user, shaped with canPost. */
export async function listChannelsFor(user) {
  const [channels, rooms] = await Promise.all([
    Conversation.find({ type: 'channel', ...schoolScope(user.school) }).sort({ lastMessageAt: -1 }).limit(CHANNELS_MAX)
      .populate('participants', PARTICIPANT_FIELDS).lean(),
    classroomIdsFor(user),
  ]);
  return channels
    .map((c) => ({ c, inAudience: isInAudience(user, c, rooms) }))
    .filter(({ inAudience }) => inAudience)
    .map(({ c, inAudience }) => shapeConversation(c, user._id, { canPost: canPostTo(user, c, inAudience) }));
}

/** Load a channel the user may read; throws 404/403. */
export async function loadReadableChannel(id, user) {
  const convo = await findConversation(id);
  if (convo.type !== 'channel') throw httpError(404, 'Channel not found.');
  const access = await channelAccess(user, convo);
  if (!access.inAudience) throw httpError(403, 'This channel is not available to you.');
  return { convo, ...access };
}
