import mongoose from 'mongoose';

const { Schema } = mongoose;

export const DOC_TYPES = ['permission_slip', 'newsletter', 'tardy_slip', 'policy', 'form', 'other'];

const acknowledgementSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    // For permission slips: the child the acknowledgement is on behalf of.
    onBehalfOf: { type: Schema.Types.ObjectId, ref: 'User' },
    signedName: { type: String, required: true }, // typed signature
    signedAt: { type: Date, default: Date.now },
    ipHash: { type: String, default: '' }, // HMAC(AUDIT_SALT, ip) for the audit trail; never returned by the API
  },
  { _id: false }
);

const documentSchema = new Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, default: '', maxlength: 2000 },
    docType: { type: String, enum: DOC_TYPES, default: 'other', index: true },

    // Storage: GridFS (bucket "uploads", fileId) or a legacy local-disk storageKey.
    fileName: { type: String, required: true },
    storage: { type: String, enum: ['gridfs', 'disk'], default: 'disk' },
    fileId: { type: Schema.Types.ObjectId },
    storageKey: { type: String, required: true }, // GridFS id string or legacy disk file name
    mimeType: { type: String, default: 'application/octet-stream' }, // server-determined
    sizeBytes: { type: Number, default: 0 },

    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    classroom: { type: Schema.Types.ObjectId, ref: 'Classroom' },

    // Role-based access control. Empty = all authenticated roles.
    visibleToRoles: [{ type: String, enum: ['student', 'parent', 'teacher', 'admin'] }],

    // Acknowledgement / digital signature (e.g. permission slips)
    requiresAcknowledgement: { type: Boolean, default: false },
    acknowledgements: { type: [acknowledgementSchema], default: [] },
  },
  { timestamps: true }
);

export default mongoose.model('Document', documentSchema);
