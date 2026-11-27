import mongoose from 'mongoose';

const { Schema } = mongoose;

export const REPORT_STATUSES = Object.freeze(['open', 'reviewed', 'dismissed', 'actioned']);

// A general account reporting another general account. Reports go to the platform owners'
// queue (/api/platform/reports); organization admins never see them.
const accountReportSchema = new Schema(
  {
    reporter: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    subject: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    contact: { type: Schema.Types.ObjectId, ref: 'Contact' },
    reason: { type: String, required: true, trim: true },
    status: { type: String, enum: REPORT_STATUSES, default: 'open' },
    note: { type: String, default: '' },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
  },
  { timestamps: true },
);

accountReportSchema.index({ status: 1, createdAt: -1 });

export default mongoose.models.AccountReport || mongoose.model('AccountReport', accountReportSchema);
