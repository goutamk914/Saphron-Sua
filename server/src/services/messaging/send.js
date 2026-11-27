import Message from '../../models/Message.js';
import Conversation from '../../models/Conversation.js';
import { encrypt, AAD } from '../../utils/crypto.js';
import { notifyMany } from '../../utils/notify.js';
import { emitToUsers } from '../../realtime/bus.js';
import { runInBackground } from '../../utils/background.js';
import { idIn } from '../../utils/validate.js';
import { scanStudentMessage } from '../safetyService.js';
import { scanAdultMessage } from '../adultSafety.js';
import { scanMemberMessage } from '../memberSafety.js';
import { isMember } from '../tenancy.js';
import User from '../../models/User.js';
import { loadSchoolFor } from '../orgContext.js';
import { effectiveSettings } from '../../utils/settings.js';
import { shapeMessage, conversationSummary, PREVIEW_MAX } from './shape.js';

const NOTIFY_PREVIEW_MAX = 100;
const NOTIFY_TYPE = { dm: 'message', group: 'group', broadcast: 'announcement', channel: 'announcement' };

const idStr = (x) => String(x._id ?? x);

/**
 * The stored notification carries a generic body (no message text). The text preview
 * is passed separately and only shown live (socket banner / push) to the recipient,
 * respecting their delivery.preview setting; it is never written to the database.
 */
function notificationFor(convo, sender) {
  if (convo.type === 'channel') {
    const title = `${convo.name}: new post from ${sender.displayName}`;
    return { type: 'announcement', title, body: `New post from ${sender.displayName}`, link: `/channels/${idStr(convo)}` };
  }
  const title = convo.type === 'group' ? `${sender.displayName} in ${convo.name}` : `New message from ${sender.displayName}`;
  return { type: NOTIFY_TYPE[convo.type] || 'message', title, body: `New message from ${sender.displayName}`, link: `/messages/${idStr(convo)}` };
}

async function bumpConversation(convo, recipientIds, body) {
  const preview = body.slice(0, PREVIEW_MAX);
  const stored = encrypt(preview, AAD.CONVERSATION_PREVIEW);
  const lastMessageAt = new Date();
  const inc = Object.fromEntries(recipientIds.map((id) => [`unread.${id}`, 1]));
  await Conversation.updateOne(
    { _id: convo._id },
    {
      $set: { lastMessageAt, lastMessagePreview: stored.value, lastMessagePreviewEncrypted: stored.encrypted },
      ...(recipientIds.length ? { $inc: inc } : {}),
    }
  );
  return { ...convo, lastMessageAt, lastMessagePreview: preview, lastMessagePreviewEncrypted: false };
}

const CHAT_TYPES = ['dm', 'group'];
const featureFor = (convo) => (convo.type === 'channel' ? 'announcements' : 'messages');

/**
 * Recipients who may receive this message live: a parent (or school policy) that turned
 * off messages/announcements for a child must also stop the socket push, not only HTTP.
 */
export async function liveRecipients(sender, convo, recipientIds) {
  if (!recipientIds.length) return [];
  const [users, school] = await Promise.all([
    User.find({ _id: { $in: recipientIds } }).select('role school settings parentControls').lean(),
    loadSchoolFor(sender),
  ]);
  const feature = featureFor(convo);
  const blocked = new Set(users.filter((u) => effectiveSettings(u, school).disabled.includes(feature)).map(idStr));
  return recipientIds.filter((id) => !blocked.has(id));
}

function queueSafetyScan({ sender, convo, msg, body, kind }) {
  if (kind !== 'text') return;
  if (isMember(sender)) {
    if (CHAT_TYPES.includes(convo.type)) runInBackground('safety', () => scanMemberMessage({ message: msg, convo, sender, body }));
    return;
  }
  if (sender.role === 'student') {
    runInBackground('safety', () => scanStudentMessage({ message: msg, convo, student: sender, body }));
  } else if (CHAT_TYPES.includes(convo.type)) {
    runInBackground('safety', () => scanAdultMessage({ message: msg, convo, sender, body }));
  }
}

/**
 * Deliver a message immediately: persist, bump unread, emit `message:new`,
 * notify (in background), and queue a post-send safety scan for students.
 * @param {object}   args.sender     user document/lean (needs _id, role, displayName)
 * @param {object}   args.convo      lean conversation
 * @param {string[]} [args.audienceIds] recipients for channels (else participants)
 */
export async function sendMessage({ sender, convo, body, clientId, kind = 'text', audienceIds }) {
  const enc = encrypt(body, AAD.MESSAGE_BODY);
  const msg = await Message.create({
    conversation: convo._id, sender: sender._id, body: enc.value, encrypted: enc.encrypted,
    kind, clientId: clientId || undefined, moderationStatus: 'not_required', visibleToRecipient: true, readBy: [sender._id],
  });
  const memberIds = (audienceIds || convo.participants || []).map(idStr);
  const recipientIds = [...new Set(memberIds)].filter((id) => id !== idStr(sender));
  const updated = await bumpConversation(convo, recipientIds, body);

  const message = shapeMessage({ ...msg.toObject(), sender: { _id: sender._id, displayName: sender.displayName, role: sender.role } });
  const live = await liveRecipients(sender, convo, recipientIds);
  emitToUsers([...live, idStr(sender)], 'message:new', {
    conversationId: idStr(convo), message, conversation: conversationSummary(updated),
  });

  const toNotify = recipientIds.filter((id) => !idIn(convo.mutedBy, id));
  if (toNotify.length) {
    const payload = { ...notificationFor(convo, sender), refModel: 'Conversation', refId: convo._id };
    runInBackground('notify', () => notifyMany(toNotify, payload, { livePreview: body.slice(0, NOTIFY_PREVIEW_MAX) }));
  }
  queueSafetyScan({ sender, convo, msg, body, kind });
  return message;
}
