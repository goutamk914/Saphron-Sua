import { decrypt, AAD } from '../../utils/crypto.js';
import { safePhotoURL } from '../../utils/profile.js';

// API shapes for conversations and messages. Messages NEVER carry safety or
// moderation data; that lives in SafetyAlert and is served to staff only.
export const PARTICIPANT_FIELDS = 'displayName role photoURL gradeLevel';
export const SENDER_FIELDS = 'displayName role';
export const PREVIEW_MAX = 80;

const idStr = (x) => (x == null ? x : String(x._id ?? x));

export const shapeParticipant = (p) => (p && p.displayName !== undefined
  ? { _id: idStr(p), displayName: p.displayName, role: p.role, photoURL: safePhotoURL(p.photoURL) }
  : { _id: idStr(p) });

/** Decrypted preview (rows written before preview encryption are plain text). */
export const previewOf = (c) => decrypt(c.lastMessagePreview || '', c.lastMessagePreviewEncrypted, AAD.CONVERSATION_PREVIEW) || '';

function unreadFor(unread, userId) {
  if (!unread) return 0;
  const key = String(userId);
  return (typeof unread.get === 'function' ? unread.get(key) : unread[key]) || 0;
}

function shapeChannel(channel) {
  if (!channel) return undefined;
  return {
    kind: channel.kind,
    postingPolicy: channel.postingPolicy,
    managers: (channel.managers || []).map(idStr),
    audience: {
      roles: [...(channel.audience?.roles || [])],
      classrooms: (channel.audience?.classrooms || []).map(idStr),
    },
  };
}

/** @param {object} c lean conversation with populated participants */
export function shapeConversation(c, viewerId, { canPost = true } = {}) {
  const me = String(viewerId);
  const participants = (c.participants || []).map(shapeParticipant);
  return {
    _id: idStr(c),
    type: c.type,
    name: c.name || '',
    description: c.description || '',
    participants,
    others: participants.filter((p) => p._id !== me),
    admins: (c.admins || []).map(idStr),
    createdBy: idStr(c.createdBy) || null,
    isSystem: Boolean(c.isSystem),
    lastMessageAt: c.lastMessageAt,
    lastMessagePreview: previewOf(c),
    unreadCount: unreadFor(c.unread, me),
    channel: shapeChannel(c.channel),
    canPost,
    muted: (c.mutedBy || []).some((u) => idStr(u) === me),
    // v1 compatibility
    subject: c.subject || '',
    classroom: c.classroom || null,
  };
}

/** @param {object} m lean message (sender populated or id) */
export function shapeMessage(m) {
  const message = {
    _id: idStr(m),
    conversation: idStr(m.conversation),
    sender: shapeParticipant(m.sender),
    body: decrypt(m.body, m.encrypted, AAD.MESSAGE_BODY),
    kind: m.kind || 'text',
    createdAt: m.createdAt,
    readBy: (m.readBy || []).map(idStr),
  };
  if (message.sender.photoURL !== undefined) delete message.sender.photoURL;
  return m.clientId ? { ...message, clientId: m.clientId } : message;
}

export const conversationSummary = (c) => ({
  _id: idStr(c), type: c.type, name: c.name || '', lastMessagePreview: previewOf(c), lastMessageAt: c.lastMessageAt,
});
