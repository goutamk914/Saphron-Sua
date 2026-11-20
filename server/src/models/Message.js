import mongoose from 'mongoose';
import Conversation from './Conversation.js';

const { Schema } = mongoose;

export const MESSAGE_KINDS = ['text', 'system'];

// Legacy v1 moderation state. v2 messages are always 'not_required' + visible;
// safety review happens after delivery through SafetyAlert.
const MODERATION_STATUS = ['not_required', 'pending', 'approved', 'rejected', 'flagged'];

const messageSchema = new Schema(
  {
    conversation: { type: Schema.Types.ObjectId, ref: 'Conversation', required: true, index: true },
    sender: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    // Body may be stored encrypted at rest (see utils/crypto). `encrypted` marks that.
    body: { type: String, required: true },
    encrypted: { type: Boolean, default: false },
    kind: { type: String, enum: MESSAGE_KINDS, default: 'text' },
    // Client-generated id for optimistic UI de-duplication.
    clientId: { type: String, maxlength: 100 },

    // Legacy moderation fields (kept for v1 compatibility).
    moderationStatus: { type: String, enum: MODERATION_STATUS, default: 'not_required', index: true },
    moderator: { type: Schema.Types.ObjectId, ref: 'User' },
    moderatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    moderatedAt: { type: Date },
    flaggedTerms: [{ type: String }],
    moderatorNote: { type: String, default: '' },
    visibleToRecipient: { type: Boolean, default: true },

    readBy: [{ type: Schema.Types.ObjectId, ref: 'User' }],
  },
  { timestamps: true }
);

messageSchema.index({ conversation: 1, createdAt: 1 });

export { Conversation };
export const MODERATION_STATUSES = MODERATION_STATUS;
export default mongoose.model('Message', messageSchema);
