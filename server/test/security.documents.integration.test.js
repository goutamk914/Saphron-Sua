import fs from 'node:fs';
import path from 'node:path';
import { bootApp, onboard, T1, P1, S1 } from './helpers/harness.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

let app;

before(async () => {
  app = await bootApp();
  await onboard(app);
});
after(async () => { await app?.close(); });

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64)]);

function form(name, bytes, fields = {}, type = 'application/octet-stream') {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  f.append('file', new Blob([bytes], { type }), name);
  return f;
}

const upload = (name, bytes, fields, type) => app.call('POST', '/documents', { as: T1, form: form(name, bytes, fields, type) });
const gridCount = () => app.models.Document.db.collection('uploads.files').countDocuments();

async function download(id, as) {
  const res = await fetch(`${app.base}/api/documents/${id}/download`, { headers: { Authorization: `Bearer demo:${as}` } });
  return { res, bytes: Buffer.from(await res.arrayBuffer()) };
}

describe('L1/OPS-02: uploads are allow-listed, sniffed and stored in GridFS', () => {
  test('a real PDF is stored in GridFS with a server-chosen content type', async () => {
    // Act
    const res = await upload('slip.pdf', PDF, { title: 'Trip slip' }, 'text/html');
    // Assert
    assert.equal(res.status, 400, 'a declared MIME that contradicts the extension is refused');
    const ok = await upload('slip.pdf', PDF, { title: 'Trip slip' }, 'application/pdf');
    assert.equal(ok.status, 201);
    assert.equal(ok.body.document.mimeType, 'application/pdf');
    assert.equal(ok.body.document.storageKey, undefined);
    const stored = await app.models.Document.findById(ok.body.document._id).lean();
    assert.equal(stored.storage, 'gridfs');
    const file = await app.models.Document.db.collection('uploads.files').findOne({ _id: stored.fileId });
    assert.equal(String(file.metadata.docId), ok.body.document._id);
  });

  test('downloads are attachments with nosniff, no-store and a sandbox CSP', async () => {
    // Arrange
    const ok = await upload('newsletter.pdf', PDF, { title: 'Newsletter' }, 'application/pdf');
    // Act
    const { res, bytes } = await download(ok.body.document._id, P1);
    // Assert
    assert.equal(res.status, 200);
    assert.ok(bytes.equals(PDF));
    assert.match(res.headers.get('content-disposition'), /^attachment; filename="newsletter.pdf"/);
    assert.equal(res.headers.get('content-type'), 'application/pdf');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(res.headers.get('content-security-policy'), /sandbox/);
    assert.ok(await app.models.AuditLog.exists({ action: 'document.download', targetId: ok.body.document._id }));
  });

  test('executables, scripts, HTML/SVG, trailing-dot names and disguised files are rejected', async () => {
    // Act
    const results = await Promise.all([
      upload('evil.exe', EXE), upload('a.exe.', EXE), upload('a.ps1', Buffer.from('Write-Host hi')),
      upload('page.html', Buffer.from('<script>1</script>')), upload('logo.svg', Buffer.from('<svg/>')),
      upload('report.pdf', EXE), upload('notes.txt', Buffer.from([0, 1, 2, 0])),
    ]);
    // Assert
    assert.deepEqual(results.map((r) => r.status), [400, 400, 400, 400, 400, 400, 400]);
  });

  test('a failed document create leaves no stored file behind', async () => {
    // Arrange
    const before = await gridCount();
    // Act
    const res = await upload('slip.pdf', PDF, { docType: 'bogus' }, 'application/pdf');
    const res2 = await upload('slip.pdf', PDF, { classroom: '0'.repeat(24) }, 'application/pdf');
    // Assert
    assert.equal(res.status, 400);
    assert.equal(res2.status, 403);
    assert.equal(await gridCount(), before);
  });

  test('deleting a document deletes its stored bytes', async () => {
    // Arrange
    const ok = await upload('old.pdf', PDF, {}, 'application/pdf');
    const before = await gridCount();
    // Act
    const del = await app.as(T1).del(`/documents/${ok.body.document._id}`);
    // Assert
    assert.equal(del.status, 200);
    assert.equal(await gridCount(), before - 1);
  });

  test('files over 10 MB get 413 and are never stored', async () => {
    // Arrange
    const big = Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]);
    const before = await gridCount();
    // Act
    const res = await upload('big.pdf', big, {}, 'application/pdf');
    // Assert
    assert.equal(res.status, 413);
    assert.equal(await gridCount(), before);
  });

  test('students and parents cannot upload', async () => {
    // Act
    const res = await app.call('POST', '/documents', { as: S1, form: form('a.pdf', PDF, {}, 'application/pdf') });
    // Assert
    assert.equal(res.status, 403);
  });

  test('a legacy document stored on local disk can still be downloaded', async () => {
    // Arrange
    const { LEGACY_UPLOAD_DIR } = await import('../src/services/documents/storage.js');
    fs.mkdirSync(LEGACY_UPLOAD_DIR, { recursive: true });
    const key = `legacy_test_${Date.now()}.pdf`;
    fs.writeFileSync(path.join(LEGACY_UPLOAD_DIR, key), PDF);
    const t1 = await app.models.User.findOne({ email: T1 }).lean();
    const doc = await app.models.Document.create({ title: 'Old', fileName: 'old.pdf', storageKey: key, uploadedBy: t1._id });
    try {
      // Act
      const { res, bytes } = await download(doc._id, P1);
      // Assert
      assert.equal(res.status, 200);
      assert.ok(bytes.equals(PDF));
      assert.match(res.headers.get('content-disposition'), /^attachment/);
    } finally {
      fs.rmSync(path.join(LEGACY_UPLOAD_DIR, key), { force: true });
    }
  });
});
