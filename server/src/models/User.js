import mongoose from 'mongoose';
import { safePhotoURL, withSafePhoto } from '../utils/profile.js';

const { Schema } = mongoose;

// Organization (school) roles. Every audience, default and fan-out uses ORG_ROLES so a
// general account never lands in an org audience.
export const ORG_ROLES = Object.freeze(['student', 'parent', 'teacher', 'admin']);
// A general account: not tied to any organization (school is always null).
export const MEMBER_ROLE = 'member';
export const ROLES = Object.freeze([...ORG_ROLES, MEMBER_ROLE]);
export const PLATFORM_ROLES = Object.freeze(['owner']);

const notificationPrefsSchema = new Schema(
  {
    messages: { type: Boolean, default: true },
    tickets: { type: Boolean, default: true },
    events: { type: Boolean, default: true },
    announcements: { type: Boolean, default: true },
    surveys: { type: Boolean, default: true },
    rewards: { type: Boolean, default: true },
    channel: { type: String, enum: ['in_app', 'email', 'both'], default: 'in_app' },
  },
  { _id: false }
);

// Parent-set controls on a child (see utils/settings.js).
const controlsSchema = new Schema(
  {
    locked: { type: Schema.Types.Mixed, default: () => ({}) },
    disabled: { type: [String], default: [] },
  },
  { _id: false, minimize: false }
);

const pushSubscriptionSchema = new Schema(
  {
    endpoint: { type: String, required: true },
    keys: {
      p256dh: { type: String, required: true },
      auth: { type: String, required: true },
    },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const userSchema = new Schema(
  {
    // Firebase UID (or a demo id in demo mode). Primary external identity.
    firebaseUid: { type: String, unique: true, sparse: true, index: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    displayName: { type: String, required: true, trim: true },
    photoURL: { type: String, default: '', set: safePhotoURL },
    role: { type: String, enum: ROLES, required: true, index: true },
    // Platform owner (set at sign-in from PLATFORM_OWNER_EMAILS; general accounts only).
    platformRole: { type: String, enum: PLATFORM_ROLES, index: true, sparse: true },

    // Tenant: the organization this account belongs to; null for a general (member) account.
    school: { type: Schema.Types.ObjectId, ref: 'School' },
    // General accounts confirm they are 13 or older; only this timestamp is stored, never the date of birth.
    ageConfirmedAt: { type: Date },

    // Student-specific
    gradeLevel: { type: String }, // e.g. "K", "1"..."5"
    classroom: { type: Schema.Types.ObjectId, ref: 'Classroom' },

    // Relationships
    // Parents -> their children (students); Students -> their parents/guardians.
    children: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    guardians: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    // Parent: newly added guardian links of a child who already had guardians are held
    // (no /api/family access) until `until`, while existing guardians are notified.
    guardianHolds: [{ _id: false, child: { type: Schema.Types.ObjectId, ref: 'User' }, until: { type: Date } }],
    // Teacher -> classrooms they own (denormalized convenience)
    teachesClassrooms: [{ type: Schema.Types.ObjectId, ref: 'Classroom' }],

    notificationPrefs: { type: notificationPrefsSchema, default: () => ({}) },

    // Parental controls flag: parent has enabled review of this child's messages.
    parentalMonitoringEnabled: { type: Boolean, default: true },

    // v2 settings: flat { "delivery.sound": false, ... } (validated in utils/settings.js).
    settings: { type: Schema.Types.Mixed, default: () => ({}) },
    parentControls: { type: controlsSchema, default: () => ({}) },
    pushSubscriptions: { type: [pushSubscriptionSchema], default: [] },

    isActive: { type: Boolean, default: true },
    // Self-signup accounts wait (inactive) until a school admin approves them.
    pendingApproval: { type: Boolean, default: false, index: true },
    // Set only on the very first account (the owner admin). The unique index makes
    // first-user bootstrap atomic: two concurrent first sign-ins cannot both win.
    bootstrapOwner: { type: Boolean, unique: true, sparse: true },
    lastLoginAt: { type: Date },
    // Set when an account is anonymized after an approved deletion request.
    deletedAt: { type: Date },
  },
  { timestamps: true, minimize: false }
);

userSchema.index({ guardians: 1 });
userSchema.index({ children: 1 });
userSchema.index({ school: 1, role: 1, isActive: 1 });

userSchema.methods.toSafeJSON = function toSafeJSON() {
  const obj = this.toObject({ versionKey: false });
  delete obj.firebaseUid;
  delete obj.pushSubscriptions;
  delete obj.guardianHolds;
  obj.photoURL = safePhotoURL(obj.photoURL);
  if (Array.isArray(obj.children)) obj.children = obj.children.map(withSafePhoto);
  return obj;
};

export default mongoose.model('User', userSchema);
