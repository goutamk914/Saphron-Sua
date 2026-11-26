import { bootApp, onboard, ADMIN, T1, S1, S2, P1, P2 } from './helpers/harness.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

let app;
let ids;

before(async () => {
  app = await bootApp();
  ({ ids } = await onboard(app));
});
after(async () => { await app?.close(); });

const dm = (from, toEmail, body) => app.as(from).post('/messages/conversations', { recipientId: ids[toEmail], body });

describe('M-04: account deletion requests', () => {
  test('a user can request deletion (idempotent 202) and admins are told', async () => {
    // Act
    const first = await app.as(P2).post('/auth/me/deletion-request', { reason: 'Moving schools' });
    const again = await app.as(P2).post('/auth/me/deletion-request', {});
    // Assert
    assert.equal(first.status, 202);
    assert.deepEqual(first.body, { ok: true });
    assert.equal(again.status, 202);
    assert.equal(await app.models.DeletionRequest.countDocuments({ user: ids[P2] }), 1);
    assert.ok(await app.models.Notification.exists({ recipient: ids[ADMIN], title: 'Account deletion requested' }));
    assert.ok(await app.models.AuditLog.exists({ action: 'user.deletion.request', targetId: ids[P2] }));
  });

  test('a pending (not yet approved) self-signup may also ask to be deleted', async () => {
    // Arrange
    const pending = await app.models.User.create({ email: 'waiting@test.org', displayName: 'Waiting', role: 'parent', isActive: false, pendingApproval: true });
    // Act
    const res = await app.as('waiting@test.org').post('/auth/me/deletion-request', {});
    // Assert
    assert.equal(res.status, 202);
    assert.ok(await app.models.DeletionRequest.exists({ user: pending._id }));
  });

  test('approving anonymizes the account, unlinks the family and keeps messages for retention', async () => {
    // Arrange
    await dm(P2, S2, 'pick-up at 3');
    const request = await app.models.DeletionRequest.findOne({ user: ids[P2], status: 'pending' }).lean();
    // Act
    const res = await app.as(ADMIN).post(`/admin/deletion-requests/${request._id}`, { action: 'approve' });
    // Assert
    assert.equal(res.status, 200);
    const user = await app.models.User.findById(ids[P2]).lean();
    assert.equal(user.displayName, 'Deleted user');
    assert.equal(user.email, `deleted+${ids[P2]}@invalid`);
    assert.equal(user.isActive, false);
    assert.equal(user.firebaseUid, undefined);
    assert.deepEqual(user.children, []);
    const kid = await app.models.User.findById(ids[S2]).lean();
    assert.ok(!kid.guardians.map(String).includes(ids[P2]));
    assert.ok(await app.models.Message.exists({ sender: ids[P2] }), 'messages are retained');
    assert.equal((await app.as(P2).get('/auth/me')).status, 403);
    assert.equal((await app.as(ADMIN).post(`/admin/deletion-requests/${request._id}`, { action: 'approve' })).status, 404);
  });

  test('admins can list requests and deny one', async () => {
    // Arrange
    await app.as(T1).post('/auth/me/deletion-request', {});
    const list = await app.as(ADMIN).get('/admin/deletion-requests?status=pending');
    const mine = list.body.requests.find((r) => r.user._id === ids[T1]);
    // Act
    const res = await app.as(ADMIN).post(`/admin/deletion-requests/${mine._id}`, { action: 'deny' });
    // Assert
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'denied');
    assert.equal((await app.models.User.findById(ids[T1]).lean()).displayName, 'Ms. Rivera');
  });
});

describe('M8/C-LG-1: audit log endpoint', () => {
  test('family thread views are audited without message text and can be filtered by student', async () => {
    // Arrange
    const convo = (await dm(S1, ADMIN, 'secret plan for the science fair')).body.conversationId;
    // Act
    await app.as(P1).get(`/family/children/${ids[S1]}/conversations/${convo}`);
    const page = await app.as(ADMIN).get(`/admin/audit?targetId=${ids[S1]}&limit=50`);
    // Assert
    assert.equal(page.status, 200);
    const row = page.body.entries.find((e) => e.action === 'family.conversation.read');
    assert.ok(row);
    assert.equal(row.actor._id, ids[P1]);
    assert.match(row.ipHash, /^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify(page.body).includes('science fair'));
  });

  test('pagination uses before + limit and non-admins get 403', async () => {
    // Act
    const first = await app.as(ADMIN).get('/admin/audit?limit=2');
    const second = await app.as(ADMIN).get(`/admin/audit?limit=2&before=${encodeURIComponent(first.body.nextBefore)}`);
    const teacher = await app.as(T1).get('/admin/audit');
    // Assert
    assert.equal(first.body.entries.length, 2);
    assert.equal(first.body.hasMore, true);
    assert.ok(new Date(second.body.entries[0].at) <= new Date(first.body.nextBefore));
    assert.equal(teacher.status, 403);
  });

  test('audit rows cannot be updated or deleted through the model', async () => {
    // Act / Assert
    await assert.rejects(() => app.models.AuditLog.deleteMany({}), /append-only/);
    await assert.rejects(() => app.models.AuditLog.updateMany({}, { $set: { action: 'x' } }), /append-only/);
  });
});

describe('C-BL-1: adult-to-student messages are scanned', () => {
  test('a grooming message from a teacher alerts admins and the parent, never that teacher', async () => {
    // Arrange
    const count = (email) => app.models.Notification.countDocuments({ recipient: ids[email], type: 'safety' });
    const before = { t1: await count(T1), p1: await count(P1) };
    // Act
    await dm(T1, S1, "this is our little secret, don't tell your parents and delete the app");
    await app.drain();
    // Assert
    const alert = await app.models.SafetyAlert.findOne({ student: ids[S1], subjectAdult: ids[T1] }).lean();
    assert.ok(alert, 'alert created');
    assert.equal(await count(T1), before.t1, 'the sending teacher is not notified');
    assert.equal(await count(P1), before.p1 + 1);
    const teacherView = await app.as(T1).get('/safety/alerts');
    assert.ok(!teacherView.body.alerts.some((a) => a._id === String(alert._id)));
    const adminView = await app.as(ADMIN).get('/safety/alerts');
    assert.ok(adminView.body.alerts.some((a) => a._id === String(alert._id)));
  });

  test('adult profanity alone does not raise an alert', async () => {
    // Arrange
    const before = await app.models.SafetyAlert.countDocuments({ subjectAdult: ids[P1] });
    // Act
    await dm(P1, S1, 'damn, I forgot your lunch');
    await app.drain();
    // Assert
    assert.equal(await app.models.SafetyAlert.countDocuments({ subjectAdult: ids[P1] }), before);
  });

  test('staff notes on an alert are stored encrypted', async () => {
    // Arrange
    const alert = await app.models.SafetyAlert.findOne({ subjectAdult: ids[T1] }).lean();
    // Act
    const res = await app.as(ADMIN).post(`/safety/alerts/${alert._id}`, { status: 'reviewed', note: 'Called the family at 3pm' });
    // Assert
    assert.equal(res.status, 200);
    assert.equal(res.body.alert.note, 'Called the family at 3pm');
    const raw = await app.models.SafetyAlert.findById(alert._id).lean();
    assert.equal(raw.noteEncrypted, true);
    assert.match(raw.note, /^v2:k1:/);
  });
});

describe('Push subscription SSRF guard', () => {
  test('only known push-service hosts over https are accepted', async () => {
    // Arrange
    const keys = { p256dh: 'k', auth: 'a' };
    // Act
    const evil = await app.as(P1).post('/notifications/push/subscribe', { subscription: { endpoint: 'https://attacker.example/x', keys } });
    const tricky = await app.as(P1).post('/notifications/push/subscribe', { subscription: { endpoint: 'https://fcm.googleapis.com.evil.example/x', keys } });
    const ok = await app.as(P1).post('/notifications/push/subscribe', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys } });
    // Assert
    assert.equal(evil.status, 400);
    assert.equal(tricky.status, 400);
    assert.equal(ok.status, 200);
  });

  test('at most five subscriptions are kept per user', async () => {
    // Act
    for (let i = 0; i < 7; i += 1) {
      await app.as(P1).post('/notifications/push/subscribe', { subscription: { endpoint: `https://updates.push.services.mozilla.com/wpush/v2/${i}`, keys: { p256dh: 'k', auth: 'a' } } });
    }
    // Assert
    const user = await app.models.User.findById(ids[P1]).lean();
    assert.equal(user.pushSubscriptions.length, 5);
  });
});
