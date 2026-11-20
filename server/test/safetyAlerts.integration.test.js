import { bootApp, onboard, ADMIN, T1, T2, S1, S2, P1, P2 } from './helpers/harness.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

let app;
let ids;

before(async () => {
  app = await bootApp();
  ({ ids } = await onboard(app));
});
after(async () => { await app?.close(); });

const SAFETY_KEYS = ['moderationStatus', 'flaggedTerms', 'moderator', 'moderatorNote', 'visibleToRecipient', 'safety', 'severity', 'categories'];
const assertNoSafetyFields = (message) => {
  for (const k of SAFETY_KEYS) assert.equal(message[k], undefined, `message must not expose ${k}`);
};
const recipientsOf = (mail) => mail.to.split(',').map((s) => s.trim());

describe('flagged student message', () => {
  let cid;
  let alertId;
  const FLAGGED = 'you are so stupid and nobody likes you';

  before(async () => {
    await app.as(S1).post('/messages/conversations', { recipientId: ids[S2], body: 'hi Ben, did you finish the math?' });
    await app.as(S2).post('/messages/conversations', { recipientId: ids[S1], body: 'not yet' });
    app.mails.length = 0;
    const res = await app.as(S1).post('/messages/conversations', { recipientId: ids[S2], body: FLAGGED });
    assert.equal(res.status, 201);
    cid = res.body.conversationId;
    await app.drain();
  });

  test('is delivered immediately to the recipient', async () => {
    const view = await app.as(S2).get(`/messages/conversations/${cid}`);
    assert.equal(view.body.messages.at(-1).body, FLAGGED);
  });

  test('creates a SafetyAlert notifying teacher, admin and parent but not the student', async () => {
    const alerts = await app.models.SafetyAlert.find().lean();
    assert.equal(alerts.length, 1);
    const [alert] = alerts;
    alertId = String(alert._id);
    assert.equal(String(alert.student), ids[S1]);
    assert.equal(alert.status, 'open');
    assert.notEqual(alert.excerpt, FLAGGED, 'excerpt is encrypted at rest');
    const notified = alert.notified.map(String).sort();
    assert.deepEqual(notified, [ids[T1], ids[ADMIN], ids[P1]].sort());
    assert.ok(!notified.includes(ids[S1]));
    const studentNotes = await app.models.Notification.find({ recipient: ids[S1], type: 'safety' }).lean();
    assert.equal(studentNotes.length, 0);
    for (const who of [T1, ADMIN, P1]) {
      const n = await app.models.Notification.findOne({ recipient: ids[who], type: 'safety' }).lean();
      assert.ok(n, `${who} got an in-app safety notification`);
    }
  });

  test('emails teacher, admin and parent with the flagged message and context', () => {
    const safetyMails = app.mails.filter((m) => /Safety alert/.test(m.subject));
    const to = safetyMails.flatMap(recipientsOf).sort();
    assert.deepEqual(to, [ADMIN, P1, T1].sort());
    assert.ok(!to.includes(S1) && !to.includes(T2) && !to.includes(P2));
    const staff = safetyMails.find((m) => recipientsOf(m).includes(T1));
    assert.ok(staff.text.includes(FLAGGED));
    assert.ok(staff.text.includes('hi Ben, did you finish the math?'), 'context included');
    assert.ok(staff.text.includes('Ben Student: not yet'), 'context has sender names');
    assert.ok(staff.text.includes('Bullying'), 'category label');
    assert.ok(staff.text.includes(`http://localhost:5050/app/#/safety/${alertId}`));
    const parent = safetyMails.find((m) => recipientsOf(m).includes(P1));
    assert.ok(parent.text.includes('http://localhost:5050/app/#/family'));
    assert.ok(staff.html.includes('&#39;') || staff.html.includes(FLAGGED.split(' ')[0]));
  });

  test('safety fields are absent from student and parent API responses', async () => {
    const asStudent = await app.as(S1).get(`/messages/conversations/${cid}`);
    asStudent.body.messages.forEach(assertNoSafetyFields);
    const asParent = await app.as(P1).get(`/family/children/${ids[S1]}/conversations/${cid}`);
    assert.equal(asParent.status, 200);
    asParent.body.messages.forEach(assertNoSafetyFields);
    assert.equal(JSON.stringify(asParent.body).includes('SafetyAlert'), false);
    assert.equal((await app.as(S1).get('/safety/alerts')).status, 403);
    assert.equal((await app.as(P1).get('/safety/alerts')).status, 403);
  });

  test('teachers only see alerts for their own students', async () => {
    const t1 = await app.as(T1).get('/safety/alerts?status=open');
    assert.equal(t1.body.alerts.length, 1);
    const t2 = await app.as(T2).get('/safety/alerts');
    assert.equal(t2.body.alerts.length, 0);
    assert.equal((await app.as(T2).get(`/safety/alerts/${alertId}`)).status, 404);
  });

  test('alert detail returns decrypted excerpt and context; staff can review', async () => {
    const res = await app.as(ADMIN).get(`/safety/alerts/${alertId}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.alert.excerpt, FLAGGED);
    assert.equal(res.body.context.at(-1).body, FLAGGED);
    assert.ok(res.body.context.length >= 3);
    assert.equal((await app.as(T1).post(`/safety/alerts/${alertId}`, { status: 'bogus' })).status, 400);
    const upd = await app.as(T1).post(`/safety/alerts/${alertId}`, { status: 'reviewed', note: 'Talked with Ava.' });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.alert.status, 'reviewed');
    assert.equal(upd.body.alert.note, 'Talked with Ava.');
  });

  test('v1 moderation endpoints are compatibility shims over alerts', async () => {
    await app.as(S1).post(`/messages/conversations/${cid}/messages`, { body: 'I will hurt you after school' });
    await app.drain();
    const queue = await app.as(T1).get('/messages/moderation');
    assert.equal(queue.status, 200);
    assert.equal(queue.body.items.length, 1);
    assert.equal(queue.body.items[0].moderationStatus, 'flagged');
    const ack = await app.as(T1).post(`/messages/moderation/${queue.body.items[0]._id}`, { decision: 'approve' });
    assert.equal(ack.body.ok, true);
    assert.equal((await app.as(T1).get('/messages/moderation')).body.items.length, 0);
    assert.equal((await app.as(T1).post(`/messages/moderation/${queue.body.items[0]._id}`, { decision: 'maybe' })).status, 400);
  });
});

describe('low severity and non-student senders', () => {
  test('low severity alerts teachers in-app only, no email', async () => {
    app.mails.length = 0;
    const before = await app.models.SafetyAlert.countDocuments();
    await app.as(S2).post('/messages/conversations', { recipientId: ids[T1], body: 'damn it I forgot my homework' });
    await app.drain();
    const alert = await app.models.SafetyAlert.findOne().sort({ createdAt: -1 }).lean();
    assert.equal(await app.models.SafetyAlert.countDocuments(), before + 1);
    assert.equal(alert.severity, 'low');
    assert.deepEqual(alert.notified.map(String), [ids[T1]]);
    assert.equal(app.mails.filter((m) => /Safety alert/.test(m.subject)).length, 0);
    assert.equal(await app.models.Notification.countDocuments({ recipient: ids[P2], type: 'safety' }), 0);
  });

  test('messages from adults are not scanned', async () => {
    const before = await app.models.SafetyAlert.countDocuments();
    await app.as(T1).post('/messages/conversations', { recipientId: ids[P1], body: 'that test was stupid hard, damn' });
    await app.drain();
    assert.equal(await app.models.SafetyAlert.countDocuments(), before);
  });
});

describe('split messages and alert dedupe', () => {
  const send = async (from, to, body) => {
    const res = await app.as(from).post('/messages/conversations', { recipientId: ids[to], body });
    await app.drain();
    return res.body.conversationId;
  };
  const alertsIn = (cid) => app.models.SafetyAlert.find({ conversation: cid }).sort({ createdAt: 1 }).lean();

  test('grooming split across messages escalates via the combined scan', async () => {
    app.mails.length = 0;
    const cid = await send(S2, ADMIN, 'nobody understands you like i do');
    await send(S2, ADMIN, 'lets keep this between us');
    await send(S2, ADMIN, 'delete these messages');
    const alerts = await alertsIn(cid);
    // Alone, message 2 only scores "high"; together with message 1 it is "critical".
    const { analyzeMessage } = await import('../src/utils/safety/index.js');
    assert.equal((await analyzeMessage('lets keep this between us', { senderRole: 'student' })).severity, 'high');
    // Message 3 is no more severe than the open critical alert, so it is deduped.
    assert.deepEqual(alerts.map((a) => a.severity), ['medium', 'critical']);
    const last = alerts.at(-1);
    assert.ok(last.categories.some((c) => c.id === 'grooming'));
    assert.ok(last.notified.map(String).includes(ids[P2]));
    const parentMail = app.mails.filter((m) => /critical/.test(m.subject) && recipientsOf(m).includes(P2));
    assert.equal(parentMail.length, 1);
  });

  test('a repeat at the same severity within 10 minutes refreshes context instead of a new alert', async () => {
    const cid = await send(S1, T2, 'where do you live');
    await send(S1, T2, 'seriously where do you live');
    await send(S1, T2, 'ok see you tomorrow');
    const alerts = await alertsIn(cid);
    assert.equal(alerts.length, 1);
    const detail = await app.as(ADMIN).get(`/safety/alerts/${alerts[0]._id}`);
    assert.equal(detail.body.context.at(-1).body, 'seriously where do you live');
  });

  test('a new category at the same severity always creates its own alert', async () => {
    app.mails.length = 0;
    const cid = await send(S2, T2, 'i want to kms');
    await send(S2, T2, 'im going to bring a gun to school tomorrow');
    const alerts = await alertsIn(cid);
    assert.equal(alerts.length, 2);
    assert.deepEqual(alerts.map((a) => a.severity), ['critical', 'critical']);
    assert.ok(alerts[1].categories.some((c) => c.id === 'weapons'));
    assert.ok(alerts[1].notified.map(String).includes(ids[P2]));
    const weaponMails = app.mails.filter((m) => /critical/.test(m.subject) && m.html.includes('gun'));
    assert.ok(weaponMails.length >= 1);
  });
});
