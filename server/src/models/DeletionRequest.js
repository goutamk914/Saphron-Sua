import mongoose from 'mongoose';

const { Schema } = mongoose;

export const DELETION_STATUSES = ['pending', 'approved', 'denied'];

// "Delete my account" requests (Apple 5.1.1(v), COPPA). An admin approves (anonymize) or denies.
const deletionRequestSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    reason: { type: String, default: '' },
    status: { type: String, enum: DELETION_STATUSES, default: 'pending', index: true },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    decidedAt: { type: Date },
  },
  { timestamps: true }
);

// At most one pending request per user.
deletionRequestSchema.index({ user: 1 }, { unique: true, partialFilterExpression: { status: 'pending' }, name: 'one_pending_per_user' });

export default mongoose.model('DeletionRequest', deletionRequestSchema);
