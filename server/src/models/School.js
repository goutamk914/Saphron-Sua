import mongoose from 'mongoose';

const { Schema } = mongoose;

export const ORG_TYPES = ['school', 'district', 'county'];

// Per-role policy: settings the school locks and features/pages it disables.
const policySchema = new Schema(
  {
    locked: { type: Schema.Types.Mixed, default: () => ({}) },
    disabled: { type: [String], default: [] },
  },
  { _id: false, minimize: false }
);

const schoolSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    type: { type: String, enum: ORG_TYPES, default: 'school' },
    emailDomain: { type: String, lowercase: true, trim: true }, // e.g. "yourschool.org"
    address: { type: String, trim: true, default: '' },
    phone: { type: String, trim: true, default: '' },
    website: { type: String, trim: true, default: '' },
    contactEmail: { type: String, trim: true, lowercase: true, default: '' },
    timezone: { type: String, default: 'America/New_York' },
    onboardingComplete: { type: Boolean, default: false },
    policies: {
      student: { type: policySchema, default: () => ({}) },
      parent: { type: policySchema, default: () => ({}) },
      teacher: { type: policySchema, default: () => ({}) },
    },
  },
  { timestamps: true }
);

export default mongoose.model('School', schoolSchema);
