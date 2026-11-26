import mongoose from 'mongoose';
import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import Document, { DOC_TYPES } from '../models/Document.js';
import User from '../models/User.js';
import Classroom from '../models/Classroom.js';
import { optionalQueryEnum, assertId, requireText, parseLimit, parseBefore, idIn } from '../utils/validate.js';
import { ipHash } from '../utils/crypto.js';
import { notify } from '../utils/notify.js';
import { visibilityFilter } from '../services/classroomScope.js';

const SIGNED_NAME_MAX = 120;
const PUBLIC_FIELDS = ['_id', 'title', 'description', 'docType', 'fileName', 'mimeType', 'sizeBytes', 'uploadedBy',
  'classroom', 'visibleToRoles', 'requiresAcknowledgement', 'createdAt', 'updatedAt'];

/** Uploader and admins see who signed (never the IP hash); everyone else sees only their own state. */
export function shapeDocument(d, me) {
  const acks = d.acknowledgements || [];
  const base = Object.fromEntries(PUBLIC_FIELDS.filter((k) => d[k] !== undefined).map((k) => [k, d[k]]));
  const shaped = {
    ...base,
    acknowledgedByMe: acks.some((a) => String(a.user) === String(me._id)),
    acknowledgementCount: acks.length,
  };
  const isOwner = me.role === 'admin' || String(d.uploadedBy?._id ?? d.uploadedBy) === String(me._id);
  if (!isOwner) return shaped;
  return { ...shaped, acknowledgements: acks.map(({ user, onBehalfOf, signedName, signedAt }) => ({ user, onBehalfOf, signedName, signedAt })) };
}

/** A document the user may see (404 otherwise, so ids of other classes are not confirmed). */
export async function loadVisibleDocument(user, id) {
  const filter = await visibilityFilter(user, { ownerField: 'uploadedBy' });
  const doc = await Document.findOne({ $and: [{ _id: assertId(id, 'document id') }, filter] });
  if (!doc) throw httpError(404, 'Document not found.');
  return doc;
}

// GET /api/documents?docType=&before=&limit= - role- and classroom-filtered listing.
export const listDocuments = asyncHandler(async (req, res) => {
  const me = req.user;
  const docType = optionalQueryEnum(req.query.docType, 'docType', DOC_TYPES);
  const before = parseBefore(req.query.before);
  const limit = parseLimit(req.query.limit);
  const and = [await visibilityFilter(me, { ownerField: 'uploadedBy' })];
  if (docType) and.push({ docType });
  if (before) and.push({ createdAt: { $lt: before } });
  const docs = await Document.find({ $and: and }).sort({ createdAt: -1 }).limit(limit + 1)
    .populate('uploadedBy', 'displayName role').lean();
  res.json({ documents: docs.slice(0, limit).map((d) => shapeDocument(d, me)), hasMore: docs.length > limit });
});

async function loadOwnChildFor(parent, rawChildId, doc) {
  const childId = assertId(rawChildId, 'onBehalfOf');
  if (!idIn(parent.children, childId)) throw httpError(403, 'You can only sign for your own child.');
  const child = await User.findOne({ _id: childId, role: 'student', guardians: parent._id }).select('classroom').lean();
  if (!child) throw httpError(403, 'You can only sign for your own child.');
  if (doc.classroom && String(child.classroom) !== String(doc.classroom)
    && !(await Classroom.exists({ _id: doc.classroom, students: child._id }))) {
    throw httpError(403, 'This document is for a different classroom.');
  }
  return child;
}

// POST /api/documents/:id/acknowledge { signedName, onBehalfOf } - a parent signs for their own child.
export const acknowledgeDocument = asyncHandler(async (req, res) => {
  const me = req.user;
  if (me.role !== 'parent') throw httpError(403, 'Only a parent or guardian can sign this document.');
  const doc = await loadVisibleDocument(me, req.params.id);
  if (!doc.requiresAcknowledgement) throw httpError(400, 'This document does not require acknowledgement.');
  const signedName = requireText(req.body?.signedName, 'signedName', SIGNED_NAME_MAX);
  const child = await loadOwnChildFor(me, req.body?.onBehalfOf, doc);
  const entry = { user: me._id, onBehalfOf: child._id, signedName, signedAt: new Date(), ipHash: ipHash(req.ip) };
  // Atomic: a concurrent double-submit can only add one entry.
  const result = await Document.updateOne(
    { _id: doc._id, acknowledgements: { $not: { $elemMatch: { user: me._id, onBehalfOf: child._id } } } },
    { $push: { acknowledgements: entry } },
  );
  if (!result.modifiedCount) throw httpError(409, 'Already acknowledged.');
  await notify(doc.uploadedBy, {
    type: 'document', title: `Acknowledged: ${doc.title}`, body: `${me.displayName} signed "${doc.title}".`,
    link: '/documents', refModel: 'Document', refId: doc._id,
  });
  const fresh = await Document.findById(doc._id).select('acknowledgements').lean();
  res.json({ ok: true, acknowledgementCount: fresh.acknowledgements.length });
});

export const newDocumentId = () => new mongoose.Types.ObjectId();
