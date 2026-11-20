import Message from '../../models/Message.js';
import Conversation from '../../models/Conversation.js';
import { encrypt } from '../../utils/crypto.js';
import { notifyMany } from '../../utils/notify.js';
import { emitToUsers } from '../../realtime/bus.js';
import { runInBackground } from '../../utils/background.js';
import { idIn } from '../../utils/validate.js';
import { scanStudentMessage } from '../safetyService.js';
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
  const stored = encrypt(preview);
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

/**
 * Deliver a message immediately: persist, bump unread, emit `message:new`,
 * notify (in background), and queue a post-send safety scan for students.
 * @param {object}   args.sender     user document/lean (needs _id, role, displayName)
 * @param {object}   args.convo      lean conversation
 * @param {string[]} [args.audienceIds] recipients for channels (else participants)
 */
export async function sendMessage({ sender, convo, body, clientId, kind = 'text', audienceIds }) {
  const enc = encrypt(body);
  const msg = await Message.create({
    conversation: convo._id, sender: sender._id, body: enc.value, encrypted: enc.encrypted,
    kind, clientId: clientId || undefined, moderationStatus: 'not_required', visibleToRecipient: true, readBy: [sender._id],
  });
  const memberIds = (audienceIds || convo.participants || []).map(idStr);
  const recipientIds = [...new Set(memberIds)].filter((id) => id !== idStr(sender));
  const updated = await bumpConversation(convo, recipientIds, body);

  const message = shapeMessage({ ...msg.toObject(), sender: { _id: sender._id, displayName: sender.displayName, role: sender.role } });
  emitToUsers([...recipientIds, idStr(sender)], 'message:new', {
    conversationId: idStr(convo), message, conversation: conversationSummary(updated),
  });

  const toNotify = recipientIds.filter((id) => !idIn(convo.mutedBy, id));
  if (toNotify.length) {
    const payload = { ...notificationFor(convo, sender), refModel: 'Conversation', refId: convo._id };
    runInBackground('notify', () => notifyMany(toNotify, payload, { livePreview: body.slice(0, NOTIFY_PREVIEW_MAX) }));
  }
  if (sender.role === 'student' && kind === 'text') {
    runInBackground('safety', () => scanStudentMessage({ message: msg, convo, student: sender, body }));
  }
  return message;
}
