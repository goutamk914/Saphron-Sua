import mongoose from 'mongoose';

const { Schema } = mongoose;

// A school-issued, single-use code that links a parent to one student (Schoology-style
// "parent access code"). Only an HMAC of the code is stored; the plaintext is shown once
// to the staff member who generated it.
const parentCodeSchema = new Schema(
  {
    codeHash: { type: String, required: true, unique: true },
    student: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    school: { type: Schema.Types.ObjectId, ref: 'School' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
    usedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

parentCodeSchema.index({ student: 1, usedAt: 1, revokedAt: 1 });

export default mongoose.models.ParentCode || mongoose.model('ParentCode', parentCodeSchema);
