import Message from '../../models/Message.js';
import { SENDER_FIELDS, shapeMessage } from './shape.js';

/**
 * Page of messages, oldest-first, before an optional cursor.
 * `viewer` (optional) hides legacy undelivered student messages from non-staff,
 * except the viewer's own.
 */
export async function fetchHistory(conversationId, { before, limit, viewer } = {}) {
  const filter = { conversation: conversationId };
  if (before) filter.createdAt = { $lt: before };
  if (viewer && !['teacher', 'admin'].includes(viewer.role)) {
    filter.$or = [{ visibleToRecipient: { $ne: false } }, { sender: viewer._id }];
  }
  const rows = await Message.find(filter).sort({ createdAt: -1, _id: -1 }).limit(limit + 1)
    .populate('sender', SENDER_FIELDS).lean();
  const hasMore = rows.length > limit;
  return { messages: rows.slice(0, limit).reverse().map(shapeMessage), hasMore };
}
