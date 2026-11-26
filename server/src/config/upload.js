import path from 'node:path';
import multer from 'multer';
import { ALLOWED_TYPES } from '../services/documents/fileTypes.js';

// Uploads are buffered in memory (max 10 MB, one file) and stored in MongoDB GridFS -
// Render's disk is ephemeral. Extension + declared MIME are checked here; the magic-byte
// check runs in the controller before anything is stored.
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
const FIELDS_MAX = 20;
const PARTS_MAX = 25;
const FIELD_SIZE_MAX = 8 * 1024;

const rejected = (msg) => Object.assign(new Error(msg), { status: 400 });

export function fileFilter(_req, file, cb) {
  const name = String(file.originalname || '');
  const ext = path.extname(name).toLowerCase();
  const type = ALLOWED_TYPES[ext.slice(1)];
  if (!type || name.endsWith('.') || name.endsWith(' ')) return cb(rejected('File type not allowed. Use PDF, an image (PNG, JPG, WEBP, GIF), Word, Excel, PowerPoint, TXT or CSV.'));
  const declared = String(file.mimetype || '').toLowerCase();
  if (declared && declared !== 'application/octet-stream' && !type.mimes.includes(declared)) {
    return cb(rejected('The file type does not match its extension.'));
  }
  return cb(null, true);
}

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: UPLOAD_MAX_BYTES, files: 1, fields: FIELDS_MAX, parts: PARTS_MAX, fieldSize: FIELD_SIZE_MAX },
  fileFilter,
});
