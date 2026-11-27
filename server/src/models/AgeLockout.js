import mongoose from 'mongoose';

const { Schema } = mongoose;

// After someone under 13 tries to create a general account, that email may not create
// another one for 30 days (so they cannot simply retry with a different date). Only an
// HMAC of the email is stored; MongoDB deletes the row when `expiresAt` passes.
const ageLockoutSchema = new Schema(
  {
    emailHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

ageLockoutSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.AgeLockout || mongoose.model('AgeLockout', ageLockoutSchema);
