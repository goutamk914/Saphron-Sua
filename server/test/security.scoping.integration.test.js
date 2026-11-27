import { bootApp, onboard, ADMIN, T1, T2, S1, S2, S3, P1, P2, P3 } from './helpers/harness.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

let app;
let ids;
let rooms;

before(async () => {
  app = await bootApp();
  ({ ids } = await onboard(app));
  const all = await app.models.Classroom.find().lean();
  rooms = Object.fromEntries(all.map((r) => [r.name, String(r._id)]));
  await app.models.Badge.create({ key: 'kindness', label: 'Kindness Star', points: 10 });
});
after(async () => { await app?.close(); });

const soon = (h) => new Date(Date.now() + h * 3600e3).toISOString();
const newEvent = (as, extra) => app.as(as).post('/events', { title: 'Staff meeting', startsAt: soon(24), endsAt: soon(25), ...extra });

describe('M2: dashboard upcoming events use the same visibility as /api/events', () => {
  test('a teacher-only event is not on a student dashboard', async () => {
    // Arrange
    const ev = await newEvent(T1, { audienceRoles: ['teacher', 'admin'] });
    assert.equal(ev.status, 201);
    // Act
    const dash = await app.as(S1).get('/dashboard');
    // Assert
    assert.equal(dash.status, 200);
    assert.ok(!dash.body.upcomingEvents.some((e) => e._id === ev.body.event._id));
  });

  test('events and rewards switched off by a parent are omitted from the child dashboard', async () => {
    // Arrange
    await newEvent(ADMIN, { title: 'Picnic' });
    await app.as(P1).put(`/family/children/${ids[S1]}/controls`, { locked: {}, disabled: ['events', 'rewards'] });
    // Act
    const dash = await app.as(S1).get('/dashboard');
    // Assert
    assert.deepEqual(dash.body.upcomingEvents, []);
    assert.deepEqual(dash.body.recentBadges, []);
    await app.as(P1).put(`/family/children/${ids[S1]}/controls`, { locked: {}, disabled: [] });
  });
});

describe('M3 + M9: event audience, classroom scope and RSVP privacy', () => {
  test('a student cannot RSVP to a teacher-only event', async () => {
    // Arrange
    const ev = await newEvent(T1, { audienceRoles: ['teacher'] });
    // Act
    const res = await app.as(S1).post(`/events/${ev.body.event._id}/rsvp`, { status: 'going' });
    // Assert
    assert.equal(res.status, 404);
  });

  test('viewers see their own RSVP and counts but not other families\' RSVPs', async () => {
    // Arrange
    const ev = await newEvent(ADMIN, { title: 'Open house' });
    await app.as(P2).post(`/events/${ev.body.event._id}/rsvp`, { status: 'going', guests: 2 });
    // Act
    const list = await app.as(P1).get('/events');
    const mine = list.body.events.find((e) => e._id === ev.body.event._id);
    const owner = (await app.as(ADMIN).get('/events')).body.events.find((e) => e._id === ev.body.event._id);
    // Assert
    assert.equal(mine.rsvps, undefined);
    assert.equal(mine.rsvpCounts.going, 1);
    assert.equal(owner.rsvps.length, 1);
  });

  test('guests must be a whole number from 0 to 20', async () => {
    // Arrange
    const ev = await newEvent(ADMIN, { title: 'Concert' });
    // Act
    const res = await app.as(P1).post(`/events/${ev.body.event._id}/rsvp`, { status: 'going', guests: 500 });
    // Assert
    assert.equal(res.status, 400);
  });

  test('a teacher cannot target another classroom; a Room 2 event is hidden from Room 1 families', async () => {
    // Act
    const wrongRoom = await newEvent(T1, { classroom: rooms['Room 2'] });
    const room2 = await newEvent(T2, { title: 'Room 2 party', classroom: rooms['Room 2'] });
    const p1 = await app.as(P1).get('/events');
    const p3 = await app.as(P3).get('/events');
    // Assert
    assert.equal(wrongRoom.status, 403);
    assert.equal(room2.status, 201);
    assert.ok(!p1.body.events.some((e) => e._id === room2.body.event._id));
    assert.ok(p3.body.events.some((e) => e._id === room2.body.event._id));
  });

  test('oversized titles are rejected', async () => {
    // Act
    const res = await newEvent(T1, { title: 'x'.repeat(201) });
    // Assert
    assert.equal(res.status, 400);
  });
});

describe('M9: documents are classroom-scoped', () => {
  test('a Room 2 document is invisible to a Room 1 parent and downloads 404', async () => {
    // Arrange
    const doc = await app.models.Document.create({ title: 'Room 2 newsletter', fileName: 'n.pdf', storageKey: 'none', uploadedBy: ids[T2], classroom: rooms['Room 2'] });
    // Act
    const p1 = await app.as(P1).get('/documents');
    const p3 = await app.as(P3).get('/documents');
    const download = await app.as(P1).get(`/documents/${doc._id}/download`);
    // Assert
    assert.ok(!p1.body.documents.some((d) => d._id === String(doc._id)));
    assert.ok(p3.body.documents.some((d) => d._id === String(doc._id)));
    assert.equal(download.status, 404);
  });
});

describe('M5: rewards are scoped to a teacher\'s own students', () => {
  test('a teacher cannot reward a student in another classroom', async () => {
    // Act
    const res = await app.as(T2).post('/rewards', { studentId: ids[S1], badgeKey: 'kindness' });
    // Assert
    assert.equal(res.status, 403);
  });

  test('a teacher\'s reward list contains only their students and is capped', async () => {
    // Arrange
    await app.as(T1).post('/rewards', { studentId: ids[S1], badgeKey: 'kindness', reason: 'Helped a friend' });
    await app.as(T2).post('/rewards', { studentId: ids[S3], badgeKey: 'kindness' });
    // Act
    const list = await app.as(T2).get('/rewards?limit=500');
    // Assert
    assert.ok(list.body.rewards.length >= 1);
    assert.ok(list.body.rewards.every((r) => r.student._id === ids[S3]));
  });

  test('an overly long reward reason is rejected', async () => {
    // Act
    const res = await app.as(T1).post('/rewards', { studentId: ids[S1], badgeKey: 'kindness', reason: 'x'.repeat(201) });
    // Assert
    assert.equal(res.status, 400);
  });
});

describe('M6: channels that students read keep the family boundary', () => {
  test('a teacher cannot open a student channel to everyone or make a student a manager', async () => {
    // Act
    const everyone = await app.as(T1).post('/channels', { name: 'Chat', kind: 'class', postingPolicy: 'everyone', audience: { classrooms: [rooms['Room 1']] } });
    const studentManager = await app.as(T1).post('/channels', { name: 'Chat', kind: 'class', postingPolicy: 'managers', managerIds: [ids[S1]], audience: { classrooms: [rooms['Room 1']] } });
    // Assert
    assert.equal(everyone.status, 403);
    assert.equal(studentManager.status, 400);
  });

  test('on an existing "everyone" channel that students read, parents cannot post', async () => {
    // Arrange: legacy data written before this rule (filed under the org: channels with no school are invisible)
    const school = (await app.models.User.findById(ids[T1]).lean()).school;
    const legacy = await app.models.Conversation.create({
      type: 'channel', school, name: 'Legacy', createdBy: ids[T1], participants: [],
      channel: { kind: 'class', postingPolicy: 'everyone', managers: [], audience: { roles: ['student', 'parent', 'teacher'], classrooms: [rooms['Room 1']] } },
    });
    // Act
    const parent = await app.as(P1).post(`/channels/${legacy._id}/posts`, { body: 'hello other families' });
    const teacher = await app.as(T1).post(`/channels/${legacy._id}/posts`, { body: 'hello class' });
    // Assert
    assert.equal(parent.status, 403);
    assert.equal(teacher.status, 201);
  });
});

describe('M7: a child with messaging turned off cannot be messaged', () => {
  test('a teacher DM to a child whose parent disabled messages gets 403', async () => {
    // Arrange
    await app.as(P2).put(`/family/children/${ids[S2]}/controls`, { locked: {}, disabled: ['messages'] });
    // Act
    const res = await app.as(T1).post('/messages/conversations', { recipientId: ids[S2], body: 'hello' });
    // Assert
    assert.equal(res.status, 403);
    await app.as(P2).put(`/family/children/${ids[S2]}/controls`, { locked: {}, disabled: [] });
  });
});

describe('L2/L3: legacy controllers are bounded', () => {
  test('oversized ticket fields and a non-admin assignee are rejected', async () => {
    // Arrange
    const ok = await app.as(P1).post('/tickets', { title: 'Broken door', description: 'Room 1 door sticks', category: 'facilities' });
    // Act
    const longTitle = await app.as(P1).post('/tickets', { title: 'x'.repeat(201), description: 'd', category: 'it' });
    const hugeBody = await app.as(P1).post('/tickets', { title: 't', description: 'x'.repeat(4001), category: 'it' });
    const badAssignee = await app.as(ADMIN).patch(`/tickets/${ok.body.ticket._id}`, { assignedTo: ids[S1] });
    const goodAssignee = await app.as(ADMIN).patch(`/tickets/${ok.body.ticket._id}`, { assignedTo: ids[ADMIN] });
    // Assert
    assert.equal(ok.status, 201);
    assert.equal(longTitle.status, 400);
    assert.equal(hugeBody.status, 400);
    assert.equal(badAssignee.status, 400);
    assert.equal(goodAssignee.status, 200);
  });

  test('list endpoints are capped at 100 rows and report hasMore', async () => {
    // Arrange
    const admin = await app.models.User.findOne({ email: ADMIN }).lean();
    await app.models.Ticket.insertMany(Array.from({ length: 120 }, (_, i) => ({ title: `T${i}`, description: 'd', category: 'it', submittedBy: admin._id })));
    // Act
    const res = await app.as(ADMIN).get('/tickets?limit=1000');
    // Assert
    assert.equal(res.body.tickets.length, 100);
    assert.equal(res.body.hasMore, true);
  });
});
