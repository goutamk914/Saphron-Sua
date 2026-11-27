import Conversation from '../models/Conversation.js';
import { isValidId } from '../utils/validate.js';
import { effectiveSettings } from '../utils/settings.js';
import { loadSchoolFor } from '../services/orgContext.js';
import { markConversationRead } from '../services/messaging/read.js';
import { emitToUsers, onUserReset } from './bus.js';
import { hasBlockWithAny } from '../services/contacts/index.js';
import { queryPresence } from './presence.js';
import { parseConversationPayload, parseTypingPayload, parsePresencePayload } from './guard.js';

const MEMBERSHIP_TTL_MS = 30_000;
const SETTINGS_TTL_MS = 60_000;
const CACHE_MAX = 5000;
const membershipCache = new Map(); // `${userId}:${convId}` -> { convo, expires }

/** Drop cached memberships of a user whose sockets were reset (tenant change, block, deactivation). */
function forgetUser(userId) {
  const prefix = `${userId}:`;
  for (const key of membershipCache.keys()) if (key.startsWith(prefix)) membershipCache.delete(key);
}
onUserReset(forgetUser);

/**
 * Cached lookup of a dm/group conversation the user participates in (or null). A conversation
 * with someone the user has a block with counts as none (no typing, read receipts or presence).
 */
export async function memberConversation(userId, conversationId) {
  if (!isValidId(conversationId)) return null;
  const key = `${userId}:${conversationId}`;
  const hit = membershipCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.convo;
  const found = await Conversation.findOne({ _id: conversationId, participants: userId, type: { $in: ['dm', 'group'] } })
    .select('participants type').lean();
  const convo = found && await hasBlockWithAny(userId, found.participants) ? null : found;
  if (membershipCache.size >= CACHE_MAX) membershipCache.clear();
  membershipCache.set(key, { convo, expires: Date.now() + MEMBERSHIP_TTL_MS });
  return convo;
}

export const clearMembershipCache = () => membershipCache.clear();

async function settingsFor(socket) {
  const cached = socket.data.settings;
  if (cached && cached.expires > Date.now()) return cached.values;
  const user = socket.data.user;
  const values = effectiveSettings(user, await loadSchoolFor(user)).values;
  socket.data.settings = { values, expires: Date.now() + SETTINGS_TTL_MS };
  return values;
}

const othersIn = (convo, me) => convo.participants.map(String).filter((id) => id !== String(me));

const safely = (label, fn) => async (...args) => {
  try {
    await fn(...args);
  } catch (err) {
    console.warn(`[realtime:${label}]`, err.message);
  }
};

export function registerHandlers(socket) {
  const user = socket.data.user;

  socket.on('typing', safely('typing', async (payload) => {
    const typing = parseTypingPayload(payload);
    if (!typing) return;
    const convo = await memberConversation(user._id, typing.conversationId);
    if (!convo || (await settingsFor(socket))['privacy.typingIndicators'] === false) return;
    emitToUsers(othersIn(convo, user._id), 'typing', {
      conversationId: String(convo._id), user: { _id: String(user._id), displayName: user.displayName }, isTyping: typing.isTyping,
    });
  }));

  socket.on('read', safely('read', async (payload) => {
    const conversationId = parseConversationPayload(payload);
    if (!conversationId) return;
    const convo = await memberConversation(user._id, conversationId);
    if (convo) await markConversationRead(user, convo, await settingsFor(socket));
  }));

  socket.on('presence:query', safely('presence', async (payload, ack) => {
    if (typeof ack !== 'function') return;
    const ids = parsePresencePayload(payload);
    ack(ids ? await queryPresence(user, ids) : {});
  }));
}
