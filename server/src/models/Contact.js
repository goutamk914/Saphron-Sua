import mongoose from 'mongoose';

const { Schema } = mongoose;

export const CONTACT_STATUSES = Object.freeze(['pending', 'accepted', 'declined', 'blocked']);

// A relationship between two general (member) accounts. There is at most one document per
// pair: `pairKey` is the two user ids sorted and joined, so a request in either direction
// finds the same row. Members may message each other only while the status is `accepted`.
const contactSchema = new Schema(
  {
    pairKey: { type: String, required: true, unique: true },
    requester: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    recipient: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: CONTACT_STATUSES, default: 'pending' },
    // Who blocked (only that person may unblock).
    blockedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    respondedAt: { type: Date },
  },
  { timestamps: true },
);

contactSchema.index({ recipient: 1, status: 1 });
contactSchema.index({ requester: 1, status: 1 });

export default mongoose.models.Contact || mongoose.model('Contact', contactSchema);
