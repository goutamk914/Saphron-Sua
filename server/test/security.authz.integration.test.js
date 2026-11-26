import { bootApp, onboard, ADMIN, T1, T2, S1, S2, S3, P1, P2, P3 } from './helpers/harness.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

let app;
let ids;

before(async () => {
  app = await bootApp();
  ({ ids } = await onboard(app));
});
after(async () => { await app?.close(); });

const REASON = 'Verified with the school office';
const dm = (from, toEmail, body) => app.as(from).post('/messages/conversations', { recipientId: ids[toEmail], body });
const auditRows = (action, extra = {}) => app.models.AuditLog.find({ action, ...extra }).lean();

describe('H1: legacy moderation endpoint authorizes before fetching', () => {
  test('a teacher outside the student\'s classroom gets 404 and no message body', async () => {
    // Arrange: S1 -> S2 private DM, nothing flagged
    const sent = await dm(S1, S2, 'PRIVATE-SECRET-BODY');
    const messageId = sent.body.message._id;
    // Act
    const res = await app.as(T2).post(`/messages/moderation/${messageId}`, { decision: 'approve' });
    // Assert
    assert.equal(res.status, 404);
    assert.equal(res.body.message, undefined);
    assert.ok(!JSON.stringify(res.body).includes('PRIVATE-SECRET-BODY'));
  });

  test('the classroom teacher can acknowledge an in-scope alert', async () => {
    // Arrange
    await dm(S1, S2, 'you are so stupid and nobody likes you');
    await app.drain();
    const alert = await app.models.SafetyAlert.findOne({ student: ids[S1] }).sort({ createdAt: -1 }).lean();
    // Act
    const res = await app.as(T1).post(`/messages/moderation/${alert.message}`, { decision: 'approve' });
    // Assert
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal((await auditRows('moderation.ack')).length, 1);
  });
});

describe('H2: guardian links are symmetric and revocation prunes access', () => {
  test('unlinking requires a reason', async () => {
    // Act
    const res = await app.call('DELETE', `/admin/users/${ids[S1]}/guardians/${ids[P1]}`, { as: ADMIN });
    // Assert
    assert.equal(res.status, 400);
  });

  test('after an unlink the parent cannot DM the child, leaves shared groups and gets no safety emails', async () => {
    // Arrange: P1 is in a group with S1 and in a DM with S1
    const group = await app.as(T1).post('/messages/groups', { name: 'Field trip', memberIds: [ids[S1], ids[S2], ids[P1], ids[P2]] });
    assert.equal(group.status, 201);
    await dm(P1, S1, 'hi sweetie');
    // Act
    const res = await app.call('DELETE', `/admin/users/${ids[S1]}/guardians/${ids[P1]}`, { as: ADMIN, body: { reason: REASON } });
    // Assert
    assert.equal(res.status, 200);
    const [student, parent] = await Promise.all([app.models.User.findById(ids[S1]).lean(), app.models.User.findById(ids[P1]).lean()]);
    assert.ok(!student.guardians.map(String).includes(ids[P1]));
    assert.ok(!parent.children.map(String).includes(ids[S1]));
    assert.equal((await dm(P1, S1, 'still there?')).status, 403);
    const members = (await app.models.Conversation.findById(group.body.conversation._id).lean()).participants.map(String);
    assert.ok(!members.includes(ids[P1]));
    assert.ok(members.includes(ids[P2]), 'other families stay');
    const { parentIdsForStudent } = await import('../src/services/safetyService.js');
    assert.ok(!(await parentIdsForStudent(student)).includes(ids[P1]));
    assert.equal((await auditRows('user.guardian.unlink', { targetId: parent._id })).length, 1);
  });

  test('PATCH children: [] on a parent removes BOTH sides of the link', async () => {
    // Act
    const res = await app.as(ADMIN).patch(`/admin/users/${ids[P2]}`, { children: [], reason: REASON });
    // Assert
    assert.equal(res.status, 200);
    const s2 = await app.models.User.findById(ids[S2]).lean();
    assert.ok(!s2.guardians.map(String).includes(ids[P2]));
    assert.equal((await dm(P2, S2, 'hello?')).status, 403);
  });

  test('adding a second guardian notifies the existing guardian and admins, and holds the new family view', async () => {
    // Arrange: S3 already has P3; link P2 too
    const before = await app.models.Notification.countDocuments({ recipient: ids[P3], type: 'account' });
    // Act
    const res = await app.as(ADMIN).post(`/admin/users/${ids[S3]}/guardians`, { guardianIds: [ids[P2]], reason: REASON });
    await app.drain();
    // Assert
    assert.equal(res.status, 200);
    assert.equal(await app.models.Notification.countDocuments({ recipient: ids[P3], type: 'account' }), before + 1);
    assert.ok(await app.models.Notification.exists({ recipient: ids[ADMIN], type: 'account', title: /guardian was added/ }));
    const view = await app.as(P2).get(`/family/children/${ids[S3]}/conversations`);
    assert.equal(view.status, 403);
    assert.ok(view.body.holdUntil);
    const rows = await auditRows('user.guardian.link', { targetId: ids[P2] });
    assert.equal(rows.at(-1).reason, REASON);
  });

  test('a manual guardian link without a reason is rejected', async () => {
    // Act
    const res = await app.as(ADMIN).post(`/admin/users/${ids[S3]}/guardians`, { guardianIds: [ids[P1]] });
    // Assert
    assert.equal(res.status, 400);
  });
});

describe('H3 + M1: document acknowledgements', () => {
  let docId;
  before(async () => {
    const doc = await app.models.Document.create({
      title: 'Zoo trip slip', fileName: 'slip.pdf', storageKey: 'none', uploadedBy: ids[T1],
      requiresAcknowledgement: true, visibleToRoles: [],
    });
    docId = String(doc._id);
  });

  test('a parent cannot sign for someone else\'s child, and a student cannot sign at all', async () => {
    // Act
    const forOther = await app.as(P3).post(`/documents/${docId}/acknowledge`, { signedName: 'P3', onBehalfOf: ids[S1] });
    const student = await app.as(S3).post(`/documents/${docId}/acknowledge`, { signedName: 'Cara', onBehalfOf: ids[S3] });
    // Assert
    assert.equal(forOther.status, 403);
    assert.equal(student.status, 403);
  });

  test('ten concurrent signatures for the same child store exactly one entry', async () => {
    // Act
    const results = await Promise.all(Array.from({ length: 10 }, () => app.as(P3).post(`/documents/${docId}/acknowledge`, { signedName: 'Pat Three', onBehalfOf: ids[S3] })));
    // Assert
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.ok(results.filter((r) => r.status !== 200).every((r) => r.status === 409));
    const doc = await app.models.Document.findById(docId).lean();
    assert.equal(doc.acknowledgements.length, 1);
    assert.match(doc.acknowledgements[0].ipHash, /^[0-9a-f]{64}$/);
  });

  test('other families see counts only; the uploader sees who signed but never the IP hash', async () => {
    // Act
    const other = (await app.as(S1).get('/documents')).body.documents.find((d) => d._id === docId);
    const owner = (await app.as(T1).get('/documents')).body.documents.find((d) => d._id === docId);
    // Assert
    assert.equal(other.acknowledgements, undefined);
    assert.equal(other.storageKey, undefined);
    assert.equal(other.acknowledgementCount, 1);
    assert.equal(owner.acknowledgements.length, 1);
    assert.equal(owner.acknowledgements[0].ipHash, undefined);
  });
});

describe('L4 + C-AZ-5: admin power hygiene', () => {
  test('the last admin cannot deactivate or demote themselves', async () => {
    // Act
    const del = await app.as(ADMIN).del(`/admin/users/${ids[ADMIN]}`);
    const demote = await app.as(ADMIN).patch(`/admin/users/${ids[ADMIN]}`, { role: 'teacher' });
    // Assert
    assert.equal(del.status, 409);
    assert.equal(demote.status, 409);
    assert.equal((await app.models.User.findById(ids[ADMIN]).lean()).role, 'admin');
  });

  test('granting admin requires a reason, is audited and announced to admins', async () => {
    // Act
    const noReason = await app.as(ADMIN).patch(`/admin/users/${ids[T2]}`, { role: 'admin' });
    const ok = await app.as(ADMIN).patch(`/admin/users/${ids[T2]}`, { role: 'admin', reason: 'New assistant principal' });
    await app.drain();
    // Assert
    assert.equal(noReason.status, 400);
    assert.equal(ok.status, 200);
    const rows = await auditRows('user.role.change', { targetId: ids[T2] });
    assert.deepEqual(rows.at(-1).meta, { from: 'teacher', to: 'admin' });
    assert.ok(await app.models.Notification.exists({ recipient: ids[ADMIN], title: 'A new administrator was added' }));
    await app.as(ADMIN).patch(`/admin/users/${ids[T2]}`, { role: 'teacher', reason: 'Back to teaching' });
  });

  test('an admin opening a DM they are not in needs a reason and leaves an audit row', async () => {
    // Arrange
    const convo = (await dm(T1, S1, 'see you tomorrow')).body.conversationId;
    // Act
    const without = await app.as(ADMIN).get(`/messages/conversations/${convo}`);
    const withReason = await app.as(ADMIN).get(`/messages/conversations/${convo}?reason=${encodeURIComponent('Parent complaint #42 review')}`);
    // Assert
    assert.equal(without.status, 400);
    assert.equal(without.body.reasonRequired, true);
    assert.equal(withReason.status, 200);
    const rows = await auditRows('admin.conversation.read', { targetId: convo });
    assert.equal(rows.length, 1);
    assert.ok(rows[0].studentIds.map(String).includes(ids[S1]));
    assert.ok(!JSON.stringify(rows[0]).includes('see you tomorrow'));
  });
});

describe('C-AZ-3: teachers DM only their own students by default', () => {
  test('a teacher from another classroom gets 403; the classroom teacher gets 201', async () => {
    // Act
    const other = await dm(T2, S1, 'hello');
    const own = await dm(T2, S3, 'hello');
    // Assert
    assert.equal(other.status, 403);
    assert.equal(own.status, 201);
  });
});

describe('C-AZ-7: roster import cannot mint admins by default', () => {
  test('admin rows are row errors unless allowAdmins is true, and imports are audited', async () => {
    // Arrange
    const people = [{ email: 'boss@test.org', name: 'Boss', role: 'admin' }];
    // Act
    const blocked = await app.as(ADMIN).post('/admin/roster/import', { people });
    const allowed = await app.as(ADMIN).post('/admin/roster/import', { people, allowAdmins: true });
    // Assert
    assert.equal(blocked.status, 200);
    assert.match(blocked.body.errors[0].message, /Admin accounts cannot be created/);
    assert.equal(allowed.body.summary.created, 1);
    const rows = await auditRows('roster.import');
    assert.equal(rows.length, 2);
    assert.equal(rows[1].meta.allowAdmins, true);
    assert.ok(!JSON.stringify(rows).includes('boss@test.org'));
  });
});
