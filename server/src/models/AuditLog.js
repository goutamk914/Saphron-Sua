import mongoose from 'mongoose';

const { Schema } = mongoose;

// Append-only record of privileged access and changes (FERPA "record of disclosures").
// Never stores message text. No route updates or deletes rows; a TTL index expires them.
export const AUDIT_RETENTION_DAYS = 400;
const SECONDS_PER_DAY = 24 * 60 * 60;

const auditLogSchema = new Schema(
  {
    at: { type: Date, default: Date.now },
    actor: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    role: { type: String, default: '' },
    // The actor's organization when the row was written (null for general accounts and the platform owner).
    school: { type: Schema.Types.ObjectId, ref: 'School', default: null },
    action: { type: String, required: true, index: true },
    targetType: { type: String, default: '' },
    targetId: { type: Schema.Types.ObjectId, index: true },
    studentIds: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    ipHash: { type: String, default: '' }, // HMAC(AUDIT_SALT, ip), never the raw IP
    requestId: { type: String, default: '' },
    reason: { type: String, default: '' },
    meta: { type: Schema.Types.Mixed, default: undefined }, // small, no PII / message text
  },
  { versionKey: false }
);

auditLogSchema.index({ at: 1 }, { expireAfterSeconds: AUDIT_RETENTION_DAYS * SECONDS_PER_DAY });
auditLogSchema.index({ studentIds: 1, at: -1 });
auditLogSchema.index({ school: 1, at: -1 });

const refuse = () => { throw new Error('AuditLog is append-only.'); };
for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
  auditLogSchema.pre(op, refuse);
}

export default mongoose.model('AuditLog', auditLogSchema);
