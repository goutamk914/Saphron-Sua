import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';

// Document bytes live in MongoDB GridFS (bucket "uploads"). Old documents uploaded to the
// local disk (server/uploads) are still served from there when present.
export const BUCKET = 'uploads';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const LEGACY_UPLOAD_DIR = path.join(__dirname, '..', '..', '..', 'uploads');

const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: BUCKET });

/** Store a buffer; resolves to the GridFS file id. */
export function putFile(buffer, { filename, contentType, metadata }) {
  return new Promise((resolve, reject) => {
    const stream = bucket().openUploadStream(filename, { contentType, metadata });
    stream.once('error', reject);
    stream.once('finish', () => resolve(stream.id));
    stream.end(buffer);
  });
}

/** Delete a stored file; never throws (logs). */
export async function deleteFile(fileId) {
  if (!fileId) return;
  try {
    await bucket().delete(new mongoose.Types.ObjectId(String(fileId)));
  } catch (err) {
    console.warn('[documents] could not delete stored file:', err.name);
  }
}

export async function fileExists(fileId) {
  const files = await bucket().find({ _id: new mongoose.Types.ObjectId(String(fileId)) }).limit(1).toArray();
  return files.length > 0;
}

export const openDownload = (fileId) => bucket().openDownloadStream(new mongoose.Types.ObjectId(String(fileId)));

/** Legacy disk file path for a storage key, or null (keys are server-generated, never paths). */
export function legacyDiskPath(storageKey) {
  if (!/^[\w.-]+$/.test(String(storageKey || ''))) return null;
  const p = path.join(LEGACY_UPLOAD_DIR, storageKey);
  return fs.existsSync(p) ? p : null;
}
