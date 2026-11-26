import { bootApp, onboard, ONBOARDING, ADMIN, T1, T2, S1, S2, S3, P1, P2 } from './helpers/harness.js';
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
const participantsOf = async (id) => (await app.models.Conversation.findById(id).lean()).participants.map(String).sort();

describe('M-2: group composition after a student leaves or is removed', () => {
  async function familyGroup() {
    const res = await app.as(T1).post('/messages/groups', { name: 'Project team', memberIds: [ids[S1], ids[S2], ids[P1], ids[P2]] });
    assert.equal(res.status, 201);
    return res.body.conversation._id;
  }

  test('when S2 leaves, their parent P2 is removed too', async () => {
    // Arrange
    const gid = await familyGroup();
    // Act
    const res = await app.as(S2).post(`/messages/groups/${gid}/leave`);
    // Assert
    assert.equal(res.status, 200);
    assert.deepEqual(await participantsOf(gid), [ids[T1], ids[S1], ids[P1]].sort());
    assert.equal((await app.as(P2).get(`/messages/conversations/${gid}`)).status, 403);
  });

  test('when an admin removes S1, their parent P1 is removed too', async () => {
    // Arrange
    const gid = await familyGroup();
    // Act
    const res = await app.as(T1).patch(`/messages/groups/${gid}`, { removeMemberIds: [ids[S1]] });
    // Assert
    assert.equal(res.status, 200);
    assert.deepEqual(await participantsOf(gid), [ids[T1], ids[S2], ids[P2]].sort());
  });

  test('a parent whose child is still in the group stays', async () => {
    // Arrange
    const gid = await familyGroup();
    // Act
    await app.as(T1).patch(`/messages/groups/${gid}`, { removeMemberIds: [ids[P2]] });
    // Assert
    assert.deepEqual(await participantsOf(gid), [ids[T1], ids[S1], ids[S2], ids[P1]].sort());
  });
});

describe('M-4: no plaintext copies of message text', () => {
  const SECRET = 'meet me by the big oak at recess';

  test('conversation previews are encrypted at rest but readable through the API', async () => {
    // Act
    const res = await dm(S1, S2, SECRET);
    await app.drain();
    // Assert
    const raw = await app.models.Conversation.findById(res.body.conversationId).lean();
    assert.equal(raw.lastMessagePreviewEncrypted, true);
    assert.ok(!raw.lastMessagePreview.includes('oak'));
    const list = await app.as(S2).get('/messages/conversations');
    assert.equal(list.body.conversations.find((c) => c._id === res.body.conversationId).lastMessagePreview, SECRET);
  });

  test('stored message notifications carry a generic body without the text', async () => {
    // Act
    const notes = await app.models.Notification.find({ recipient: ids[S2], type: 'message' }).lean();
    // Assert
    assert.ok(notes.length >= 1);
    assert.ok(notes.every((n) => !n.body.includes('oak')));
    assert.equal(notes.at(-1).body, 'New message from Ava Student');
  });

  test('safety alerts store labels and severity only; staff detail recomputes the matches', async () => {
    // Arrange
    const FLAGGED = 'you are so stupid and nobody likes you';
    // Act
    await dm(S1, S2, FLAGGED);
    await app.drain();
    // Assert
    const alert = await app.models.SafetyAlert.findOne({ student: ids[S1] }).sort({ createdAt: -1 }).lean();
    assert.ok(!alert.summary.includes('stupid'));
    assert.match(alert.summary, /\((low|medium|high|critical)\)$/);
    assert.ok(alert.categories.every((c) => c.matches === undefined));
    const note = await app.models.Notification.findOne({ type: 'safety', refId: alert._id }).lean();
    assert.ok(!note.body.includes('stupid'));
    assert.match(note.title, /^Safety alert \((low|medium|high|critical)\)$/);
    assert.equal(note.body, 'Open Saphron Sua to review.');
    assert.ok(!note.title.includes('Ava'), 'no student name in stored/pushed notifications');
    const detail = await app.as(ADMIN).get(`/safety/alerts/${alert._id}`);
    assert.ok(detail.body.alert.categories.some((c) => Array.isArray(c.matches) && c.matches.length > 0));
  });
});

describe('M-6: parent safety email only shows their own child', () => {
  test("a parent's email omits other participants' text and names; staff get full context", async () => {
    // Arrange
    const OTHER = 'my locker code is 4512';
    const FLAGGED = 'nobody likes you, you are worthless';
    await dm(S2, S3, OTHER);
    app.mails.length = 0;
    // Act
    await dm(S3, S2, FLAGGED);
    await app.drain();
    // Assert
    const mails = app.mails.filter((m) => /Safety alert/.test(m.subject));
    const parent = mails.find((m) => m.to === 'p3@test.org');
    const staff = mails.find((m) => m.to === T2);
    assert.ok(parent, 'parent email sent');
    assert.ok(parent.text.includes(FLAGGED));
    assert.ok(!parent.text.includes(OTHER) && !parent.html.includes(OTHER));
    assert.ok(!parent.text.includes('Ben Student') && !parent.html.includes('Ben Student'));
    assert.ok(parent.text.includes('[message from another participant]'));
    assert.ok(parent.text.includes('http://localhost:5050/app/#/family'));
    assert.ok(staff.text.includes(OTHER) && staff.text.includes('Ben Student'));
  });
});

describe('L-3: safety emails are capped per student per hour', () => {
  const HOUR_MS = 60 * 60 * 1000;
  let seeded;

  async function seedEmailedAlerts(count) {
    const { Types } = app.models.SafetyAlert.base;
    const now = Date.now();
    const docs = Array.from({ length: count }, (_, i) => ({
      message: new Types.ObjectId(), conversation: new Types.ObjectId(), student: new Types.ObjectId(ids[S2]),
      severity: 'medium', status: 'reviewed', emailed: true, emailSuppressed: false, createdAt: new Date(now - (i + 1) * 1000), updatedAt: new Date(),
    }));
    return (await app.models.SafetyAlert.collection.insertMany(docs)).insertedIds;
  }

  test('beyond 5 emails in an hour the alert and in-app notifications are still created, but no email', async () => {
    // Arrange
    seeded = Object.values(await seedEmailedAlerts(5));
    app.mails.length = 0;
    // Act
    await dm(S2, T2, 'you are so stupid and nobody likes you');
    await app.drain();
    // Assert
    const alert = await app.models.SafetyAlert.findOne({ student: ids[S2] }).sort({ createdAt: -1 }).lean();
    assert.equal(alert.emailSuppressed, true);
    assert.equal(alert.emailed, false);
    assert.ok(await app.models.Notification.exists({ type: 'safety', refId: alert._id, recipient: ids[P2] }));
    assert.equal(app.mails.filter((m) => /Safety alert/.test(m.subject)).length, 0);
  });

  test('the next email after the window mentions how many alerts were not emailed', async () => {
    // Arrange (age the seeded alerts out of the hour window)
    await app.models.SafetyAlert.collection.updateMany({ _id: { $in: seeded } }, { $set: { createdAt: new Date(Date.now() - 2 * HOUR_MS) } });
    app.mails.length = 0;
    // Act
    await dm(S2, ADMIN, 'im going to bring a gun to school tomorrow');
    await app.drain();
    // Assert
    const mails = app.mails.filter((m) => /Safety alert/.test(m.subject));
    assert.ok(mails.length >= 1);
    assert.ok(mails.every((m) => m.text.includes('1 more safety alert was raised for Ben Student')));
  });
});

describe('M-5: recipient search', () => {
  test('students search people by name only, never by email', async () => {
    // Act
    const byEmail = await app.as(S1).get('/messages/recipients?q=s2%40test');
    const byName = await app.as(S1).get('/messages/recipients?q=Ben');
    const adminByEmail = await app.as(ADMIN).get('/admin/users?q=s2%40test');
    // Assert
    assert.equal(byEmail.body.recipients.length, 0);
    assert.ok(byName.body.recipients.some((r) => r._id === ids[S2]));
    assert.ok(adminByEmail.body.users.some((u) => u.email === S2));
  });
});

describe('L-1: email validation and per-recipient delivery', () => {
  test('isEmail rejects separators, brackets, quotes and whitespace', async () => {
    // Arrange
    const { isEmail } = await import('../src/utils/validate.js');
    const bad = ['a@b.org, c@d.org', 'a@b.org;c@d.org', '<a@b.org>', '"a"@b.org', 'a b@c.org', 'a@b .org'];
    // Act / Assert
    for (const v of bad) assert.equal(isEmail(v), false, v);
    assert.equal(isEmail(' ok@school.org '), true);
  });

  test('sendMail hands each recipient its own message and skips invalid addresses', async () => {
    // Arrange
    const { sendMail } = await import('../src/utils/mailer.js');
    app.mails.length = 0;
    // Act
    const sent = await sendMail({ to: ['one@test.org', 'two@test.org', 'x@y.org, evil@z.org'], subject: 'Hi', text: 'Hello' });
    // Assert
    assert.equal(sent, true);
    assert.deepEqual(app.mails.map((m) => m.to).sort(), ['one@test.org', 'two@test.org']);
  });
});

describe('L-6: query parameters must be plain strings', () => {
  test('operator objects and invalid values in query strings are rejected', async () => {
    // Act
    const tickets = await app.as(ADMIN).get('/tickets?status[$ne]=resolved');
    const ticketsBad = await app.as(ADMIN).get('/tickets?category=nope');
    const docs = await app.as(ADMIN).get('/documents?docType[$ne]=other');
    const rewards = await app.as(T1).get('/rewards?student[$ne]=x');
    const okay = await app.as(ADMIN).get('/tickets?status=open');
    // Assert
    assert.equal(tickets.status, 400);
    assert.equal(ticketsBad.status, 400);
    assert.equal(docs.status, 400);
    assert.equal(rewards.status, 400);
    assert.equal(okay.status, 200);
  });
});

describe('L-10: production access logs', () => {
  test('the production log format never includes the query string', async () => {
    // Arrange
    const morgan = (await import('morgan')).default;
    const { PROD_LOG_FORMAT } = await import('../src/app.js');
    const req = { originalUrl: '/api/messages/recipients?q=Ava', url: '/api/messages/recipients?q=Ava', method: 'GET', headers: {}, httpVersionMajor: 1, httpVersionMinor: 1, ip: '1.2.3.4' };
    const res = { statusCode: 200, getHeader: () => undefined, headersSent: true };
    // Act
    const line = morgan.compile(PROD_LOG_FORMAT)(morgan, req, res);
    // Assert
    assert.ok(line.includes('GET /api/messages/recipients HTTP/1.1'));
    assert.ok(!line.includes('Ava'));
  });
});

describe('M-3: replacing a classroom teacher', () => {
  const room1 = async () => app.models.Classroom.findOne({ name: 'Room 1' }).lean();
  const teaches = async (email) => (await app.models.User.findById(ids[email]).lean()).teachesClassrooms.map(String);
  const classChannel = async (roomId) => app.models.Conversation.findOne({ 'channel.kind': 'class', 'channel.audience.classrooms': roomId }).lean();

  test('the admin endpoint pulls the old teacher and re-points the class channel', async () => {
    // Arrange
    const room = await room1();
    // Act
    const res = await app.as(ADMIN).patch(`/admin/classrooms/${room._id}`, { teacherId: ids[T2] });
    // Assert
    assert.equal(res.status, 200);
    assert.ok(!(await teaches(T1)).includes(String(room._id)));
    assert.ok((await teaches(T2)).includes(String(room._id)));
    const channel = await classChannel(room._id);
    assert.deepEqual(channel.channel.managers.map(String), [ids[T2]]);
    assert.equal(String(channel.createdBy), ids[T2]);
  });

  test('onboarding/import reassignment does the same', async () => {
    // Arrange
    const room = await room1();
    // Act
    const res = await app.as(ADMIN).post('/admin/onboarding', { org: ONBOARDING.org, classrooms: [{ name: 'Room 1', gradeLevel: '3', teacherEmail: T1 }], people: [] });
    // Assert
    assert.equal(res.status, 200);
    assert.ok(!(await teaches(T2)).includes(String(room._id)));
    assert.ok((await teaches(T1)).includes(String(room._id)));
    const channel = await classChannel(room._id);
    assert.deepEqual(channel.channel.managers.map(String), [ids[T1]]);
    assert.equal(String((await room1()).teacher), ids[T1]);
  });
});
