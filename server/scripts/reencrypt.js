#!/usr/bin/env node
// Re-encrypt field-encrypted data with the ACTIVE key (first entry of FIELD_ENCRYPTION_KEYS).
// Batched by _id (500), resumable (re-running skips rows already on the active key).
//   node scripts/reencrypt.js --dry-run   # count rows per field that are not on the active key
//   node scripts/reencrypt.js             # rewrite them
//   node scripts/reencrypt.js --verify    # exit 1 if any row is not on the active key
// See docs/SECURITY_PLAN.md "Field encryption key rotation".
import mongoose from 'mongoose';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { encrypt, decrypt, activeKeyId, storedKeyId, AAD } from '../src/utils/crypto.js';

const BATCH = 500;
export const FIELDS = Object.freeze([
  { collection: 'messages', field: 'body', flag: 'encrypted', aad: AAD.MESSAGE_BODY },
  { collection: 'conversations', field: 'lastMessagePreview', flag: 'lastMessagePreviewEncrypted', aad: AAD.CONVERSATION_PREVIEW },
  { collection: 'safetyalerts', field: 'excerpt', flag: 'excerptEncrypted', aad: AAD.ALERT_EXCERPT },
  { collection: 'safetyalerts', field: 'context', flag: 'contextEncrypted', aad: AAD.ALERT_CONTEXT },
  { collection: 'safetyalerts', field: 'note', flag: 'noteEncrypted', aad: AAD.ALERT_NOTE },
]);

async function processField(spec, { write }) {
  const coll = mongoose.connection.db.collection(spec.collection);
  const active = activeKeyId();
  let lastId = null;
  let stale = 0;
  let failed = 0;
  for (;;) {
    const rows = await coll.find({ [spec.flag]: true, ...(lastId ? { _id: { $gt: lastId } } : {}) })
      .project({ [spec.field]: 1 }).sort({ _id: 1 }).limit(BATCH).toArray();
    if (!rows.length) break;
    lastId = rows.at(-1)._id;
    const ops = [];
    for (const row of rows) {
      if (storedKeyId(row[spec.field], true) === active) continue;
      stale += 1;
      const plain = decrypt(row[spec.field], true, spec.aad);
      if (plain.startsWith('[unable to decrypt')) { failed += 1; continue; }
      ops.push({ updateOne: { filter: { _id: row._id }, update: { $set: { [spec.field]: encrypt(plain, spec.aad).value } } } });
    }
    if (write && ops.length) await coll.bulkWrite(ops, { ordered: false });
  }
  return { stale, failed };
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const verify = process.argv.includes('--verify');
  if (!activeKeyId()) throw new Error('No field encryption key configured.');
  await connectDB();
  let remaining = 0;
  for (const spec of FIELDS) {
    const { stale, failed } = await processField(spec, { write: !dryRun && !verify });
    remaining += stale;
    console.log(`[reencrypt] ${spec.collection}.${spec.field}: ${stale} not on key ${activeKeyId()}${failed ? `, ${failed} could not be decrypted` : ''}`);
  }
  await disconnectDB();
  if (verify && remaining) process.exit(1);
}

main().catch(async (err) => {
  console.error(`[reencrypt] failed: ${err.name}: ${err.message}`);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
