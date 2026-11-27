import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import Document, { DOC_TYPES } from '../models/Document.js';
import { ORG_ROLES } from '../models/User.js';
import { requireText, optionalText } from '../utils/validate.js';
import { assertTargetClassroom } from '../services/classroomScope.js';
import { typeForName, matchesMagic, safeFileName } from '../services/documents/fileTypes.js';
import { putFile, deleteFile, openDownload, fileExists, legacyDiskPath } from '../services/documents/storage.js';
import { recordAudit, AUDIT_ACTIONS } from '../services/audit/index.js';
import { shapeDocument, loadVisibleDocument, newDocumentId } from './documentController.js';

const TITLE_MAX = 200;
const DESCRIPTION_MAX = 2000;

function parseRoles(v) {
  if (v === undefined || v === '') return [];
  let list;
  if (Array.isArray(v)) list = v;
  else {
    try { list = JSON.parse(v); } catch { list = String(v).split(','); }
  }
  if (!Array.isArray(list)) throw httpError(400, 'visibleToRoles must be a list of roles.');
  const roles = [...new Set(list.map((r) => String(r).trim()).filter(Boolean))];
  if (roles.some((r) => !ORG_ROLES.includes(r))) throw httpError(400, `visibleToRoles must be a subset of ${ORG_ROLES.join(', ')}.`);
  return roles;
}

async function parseUploadFields(req) {
  const b = req.body || {};
  const docType = b.docType === undefined || b.docType === '' ? 'other' : b.docType;
  if (!DOC_TYPES.includes(docType)) throw httpError(400, `docType must be one of ${DOC_TYPES.join(', ')}.`);
  return {
    title: requireText(b.title || req.file.originalname, 'title', TITLE_MAX),
    description: optionalText(b.description, 'description', DESCRIPTION_MAX) || '',
    docType,
    visibleToRoles: parseRoles(b.visibleToRoles),
    requiresAcknowledgement: b.requiresAcknowledgement === 'true' || b.requiresAcknowledgement === true,
    classroom: await assertTargetClassroom(req.user, b.classroom),
  };
}

// POST /api/documents (multipart, field "file") - teacher/admin. Bytes go to GridFS.
export const uploadDocument = asyncHandler(async (req, res) => {
  if (!req.file) throw httpError(400, 'A file is required.');
  const fields = await parseUploadFields(req);
  const fileName = safeFileName(req.file.originalname);
  const type = typeForName(fileName);
  if (!type || !matchesMagic(fileName, req.file.buffer)) throw httpError(400, 'The file contents do not match its type.');
  const _id = newDocumentId();
  const metadata = { owner: req.user._id, school: req.user.school || null, docId: _id };
  const fileId = await putFile(req.file.buffer, { filename: fileName, contentType: type.contentType, metadata });
  try {
    const doc = await Document.create({
      _id, ...fields, fileName, storage: 'gridfs', fileId, storageKey: String(fileId),
      mimeType: type.contentType, sizeBytes: req.file.size, uploadedBy: req.user._id,
    });
    res.status(201).json({ document: shapeDocument(doc.toObject(), req.user) });
  } catch (err) {
    await deleteFile(fileId);
    throw err;
  }
});

function setDownloadHeaders(res, doc) {
  const type = typeForName(doc.fileName);
  res.attachment(safeFileName(doc.fileName)); // sets Content-Disposition (and a guessed type, replaced next)
  res.setHeader('Content-Type', type?.contentType || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
}

// GET /api/documents/:id/download - stream the file if the user may see the document.
export const downloadDocument = asyncHandler(async (req, res) => {
  const doc = await loadVisibleDocument(req.user, req.params.id);
  const legacy = doc.storage !== 'gridfs' ? legacyDiskPath(doc.storageKey) : null;
  if (doc.storage === 'gridfs' ? !(await fileExists(doc.fileId)) : !legacy) {
    return res.status(404).json({ error: 'The file for this document is missing. Ask the uploader to upload it again.' });
  }
  await recordAudit(req, { action: AUDIT_ACTIONS.DOCUMENT_DOWNLOAD, targetType: 'Document', targetId: doc._id });
  setDownloadHeaders(res, doc);
  if (legacy) return res.sendFile(legacy, { headers: { 'Content-Type': res.getHeader('Content-Type') } });
  const stream = openDownload(doc.fileId);
  stream.once('error', (err) => (res.headersSent ? res.destroy(err) : res.status(500).json({ error: 'Server error' })));
  return stream.pipe(res);
});

// DELETE /api/documents/:id - uploader or admin; removes the stored bytes too.
export const deleteDocument = asyncHandler(async (req, res) => {
  const doc = await loadVisibleDocument(req.user, req.params.id);
  if (req.user.role !== 'admin' && String(doc.uploadedBy) !== String(req.user._id)) throw httpError(403, 'Only the uploader or an admin can delete this document.');
  await Document.deleteOne({ _id: doc._id });
  if (doc.storage === 'gridfs') await deleteFile(doc.fileId);
  res.json({ ok: true });
});
