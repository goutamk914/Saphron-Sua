import Conversation from '../models/Conversation.js';
import User from '../models/User.js';
import { effectiveSettings } from '../utils/settings.js';
import { loadSchoolFor } from '../services/orgContext.js';
import { emitToUsers, isOnline } from './bus.js';
import { blockedAmong } from '../services/contacts/index.js';

const QUERY_MAX = 100;
const CHAT_TYPES = ['dm', 'group'];

/** People who share a DM/group with the user (they care about presence), minus anyone with a block between them. */
async function contactIds(userId) {
  const ids = (await Conversation.distinct('participants', { participants: userId, type: { $in: CHAT_TYPES } }))
    .map(String).filter((id) => id !== String(userId));
  const blocked = await blockedAmong(userId, ids);
  return ids.filter((id) => !blocked.has(id));
}

export async function broadcastPresence(user, online, showOnline) {
  if (!showOnline) return;
  emitToUsers(await contactIds(user._id), 'presence', { userId: String(user._id), online });
}

/**
 * presence:query { userIds } -> { [userId]: bool }. Only the viewer's contacts (people
 * sharing a DM/group with them) can show as online; everyone else, and anyone with
 * showOnline off, reads false. At most 100 ids are answered.
 */
export async function queryPresence(viewer, userIds) {
  const ids = [...new Set((Array.isArray(userIds) ? userIds : []).map(String))]
    .filter((id) => /^[a-f\d]{24}$/i.test(id)).slice(0, QUERY_MAX);
  if (!ids.length) return {};
  const contacts = new Set(await contactIds(viewer._id));
  const visibleIds = ids.filter((id) => contacts.has(id));
  const users = visibleIds.length
    ? await User.find({ _id: { $in: visibleIds } }).select('role school settings parentControls').lean() : [];
  const school = users.length ? await loadSchoolFor(viewer) : null;
  const online = new Map(users.map((u) => {
    const visible = effectiveSettings(u, school).values['privacy.showOnline'] !== false;
    return [String(u._id), visible && isOnline(u._id)];
  }));
  return Object.fromEntries(ids.map((id) => [id, online.get(id) === true]));
}
