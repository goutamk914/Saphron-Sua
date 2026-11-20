import mongoose from 'mongoose';

const { Schema } = mongoose;

export const CONVERSATION_TYPES = ['dm', 'group', 'channel', 'broadcast'];
export const CHANNEL_KINDS = ['announcement', 'pta', 'class'];
export const POSTING_POLICIES = ['admins', 'managers', 'everyone'];

const channelSchema = new Schema(
  {
    kind: { type: String, enum: CHANNEL_KINDS, required: true },
    postingPolicy: { type: String, enum: POSTING_POLICIES, default: 'admins' },
    managers: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    audience: {
      roles: [{ type: String, enum: ['student', 'parent', 'teacher', 'admin'] }],
      classrooms: [{ type: Schema.Types.ObjectId, ref: 'Classroom' }],
    },
  },
  { _id: false }
);

// A Conversation groups messages: DM, group chat, channel (announcement board)
// or a legacy v1 class broadcast.
const conversationSchema = new Schema(
  {
    type: { type: String, enum: CONVERSATION_TYPES, default: 'dm', index: true },
    school: { type: Schema.Types.ObjectId, ref: 'School' },
    participants: [{ type: Schema.Types.ObjectId, ref: 'User', index: true }],
    name: { type: String, trim: true, default: '' },
    description: { type: String, trim: true, default: '' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    admins: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    // Auto-created teacher<->student threads.
    isSystem: { type: Boolean, default: false },
    channel: { type: channelSchema, default: undefined },
    mutedBy: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    // Legacy v1 fields.
    classroom: { type: Schema.Types.ObjectId, ref: 'Classroom' },
    subject: { type: String, trim: true, default: '' },
    lastMessageAt: { type: Date, default: Date.now, index: true },
    // Encrypted at rest (utils/crypto) when FIELD_ENCRYPTION_KEY is set; older rows may be plain.
    lastMessagePreview: { type: String, default: '' },
    lastMessagePreviewEncrypted: { type: Boolean, default: false },
    // Denormalized unread counts keyed by userId string.
    unread: { type: Map, of: Number, default: {} },
  },
  { timestamps: true }
);

conversationSchema.index({ 'channel.kind': 1, 'channel.audience.classrooms': 1 });

export default mongoose.model('Conversation', conversationSchema);
