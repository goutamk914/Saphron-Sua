import Conversation from '../../models/Conversation.js';
import Message from '../../models/Message.js';
import { emitToUsers } from '../../realtime/bus.js';

/**
 * Reset my unread count. When my read receipts are on, also add me to readBy
 * and tell the other participants; when off, nobody learns that I read it.
 */
export async function markConversationRead(user, convo, effectiveValues) {
  const me = String(user._id);
  await Conversation.updateOne({ _id: convo._id }, { $set: { [`unread.${me}`]: 0 } });
  if (effectiveValues['privacy.readReceipts'] === false || convo.type === 'channel') return;
  const res = await Message.updateMany(
    { conversation: convo._id, readBy: { $ne: user._id } },
    { $addToSet: { readBy: user._id } }
  );
  if (!res.modifiedCount) return;
  const others = (convo.participants || []).map((p) => String(p._id ?? p)).filter((id) => id !== me);
  emitToUsers(others, 'read', { conversationId: String(convo._id), userId: me, at: new Date().toISOString() });
}
