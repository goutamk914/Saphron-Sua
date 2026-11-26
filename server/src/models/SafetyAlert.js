import mongoose from 'mongoose';

const { Schema } = mongoose;

export const ALERT_STATUSES = ['open', 'reviewed', 'dismissed', 'escalated'];
export const SEVERITIES = ['none', 'low', 'medium', 'high', 'critical'];

// `matches` (matched words from the message) is no longer stored - staff detail views
// recompute it from the decrypted excerpt. Older alerts may still carry it.
const categorySchema = new Schema(
  {
    id: { type: String },
    label: { type: String },
    severity: { type: String },
    matches: { type: Schema.Types.Mixed },
    reason: { type: String },
  },
  { _id: false }
);

// Created after a flagged STUDENT message is delivered. Staff/parents only.
const safetyAlertSchema = new Schema(
  {
    school: { type: Schema.Types.ObjectId, ref: 'School' },
    message: { type: Schema.Types.ObjectId, ref: 'Message', required: true, index: true },
    conversation: { type: Schema.Types.ObjectId, ref: 'Conversation', required: true },
    student: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    // Set when the flagged message was written by an ADULT to a student (grooming etc.).
    // That adult never sees the alert (services/safetyScope.js) and is never notified.
    subjectAdult: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    severity: { type: String, enum: SEVERITIES, required: true },
    score: { type: Number, default: 0 },
    escalate: { type: Boolean, default: false },
    categories: { type: [categorySchema], default: [] },
    // Category labels + severity only (never message text).
    summary: { type: String, default: '' },
    // Encrypted at rest (utils/crypto): the flagged text and a JSON context snapshot.
    excerpt: { type: String, default: '' },
    excerptEncrypted: { type: Boolean, default: false },
    context: { type: String, default: '' },
    contextEncrypted: { type: Boolean, default: false },
    status: { type: String, enum: ALERT_STATUSES, default: 'open', index: true },
    notified: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    // Email rate limit bookkeeping (see services/safetyEmailCap.js).
    emailed: { type: Boolean, default: false },
    emailSuppressed: { type: Boolean, default: false },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    // Staff free text about a child: encrypted at rest (AAD safetyalerts.note).
    note: { type: String, default: '' },
    noteEncrypted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

safetyAlertSchema.index({ status: 1, createdAt: -1 });
safetyAlertSchema.index({ student: 1, createdAt: -1 });

export default mongoose.model('SafetyAlert', safetyAlertSchema);
