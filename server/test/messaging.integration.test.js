import { bootApp, onboard, ADMIN, T1, T2, S1, S2, S3, P1, P2, P3 } from './helpers/harness.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

let app;
let ids;
let onboarding;

before(async () => {
  app = await bootApp();
  ({ result: onboarding, ids } = await onboard(app));
});
after(async () => { await app?.close(); });

const dm = (from, toEmail, body) => app.as(from).post('/messages/conversations', { recipientId: ids[toEmail], body });

describe('onboarding', () => {
  test('creates users, classrooms, teacher threads and default channels', async () => {
    const { summary, errors, org } = onboarding.body;
    assert.equal(org.onboardingComplete, true);
    assert.equal(org.name, 'Saphron Test Elementary');
    assert.deepEqual(summary, { created: 8, updated: 0, classrooms: 2, threads: 3, channels: 4 });
    assert.equal(errors.length, 2);
    assert.ok(errors.every((e) => e.section === 'people' && typeof e.row === 'number'));

    const rooms = await app.models.Classroom.find().lean();
    assert.deepEqual(rooms.map((r) => r.name).sort(), ['Room 1', 'Room 2']);
    const p3 = await app.models.User.findOne({ email: P3 }).lean();
    const s3 = await app.models.User.findOne({ email: S3 }).lean();
    assert.equal(p3.role, 'parent');
    assert.deepEqual(p3.children.map(String), [String(s3._id)]);
    assert.deepEqual(s3.guardians.map(String), [String(p3._id)]);
  });

  test('student sees an empty system thread with their teacher', async () => {
    const res = await app.as(S1).get('/messages/conversations');
    assert.equal(res.status, 200);
    const sys = res.body.conversations.find((c) => c.isSystem);
    assert.ok(sys, 'system thread exists');
    assert.equal(sys.others[0]._id, ids[T1]);
  });

  test('re-running onboarding is idempotent and never downgrades the admin', async () => {
    const again = await app.as(ADMIN).post('/admin/onboarding', {
      org: { name: 'Saphron Test Elementary' },
      people: [{ email: ADMIN, name: 'Admin', role: 'teacher' }],
    });
    assert.equal(again.status, 200);
    assert.equal(again.body.summary.threads, 0);
    assert.equal(again.body.summary.channels, 0);
    const admin = await app.models.User.findOne({ email: ADMIN }).lean();
    assert.equal(admin.role, 'admin');
  });
});

describe('direct messaging rules', () => {
  test('student -> student in the same school is allowed and delivered immediately', async () => {
    const res = await dm(S1, S2, 'Want to work on the project together?');
    assert.equal(res.status, 201);
    const convo = await app.as(S2).get(`/messages/conversations/${res.body.conversationId}`);
    assert.equal(convo.status, 200);
    assert.equal(convo.body.messages.at(-1).body, 'Want to work on the project together?');
  });

  test('student -> another kid\'s parent is forbidden', async () => {
    const res = await dm(S1, P2, 'hi');
    assert.equal(res.status, 403);
  });

  test('student -> own parent is allowed', async () => {
    const res = await dm(S1, P1, 'Can you pick me up?');
    assert.equal(res.status, 201);
  });

  test('parent -> another family\'s child is forbidden, own child allowed', async () => {
    assert.equal((await dm(P1, S2, 'hello')).status, 403);
    assert.equal((await dm(P1, S1, 'On my way')).status, 201);
  });

  test('parent -> parent is forbidden; parent -> teacher allowed', async () => {
    assert.equal((await dm(P1, P2, 'hi')).status, 403);
    assert.equal((await dm(P1, T1, 'Question about homework')).status, 201);
  });

  test('message validation: empty and oversized bodies, bad ids', async () => {
    const start = await dm(S1, T1, 'Hello teacher');
    const path = `/messages/conversations/${start.body.conversationId}/messages`;
    assert.equal((await app.as(S1).post(path, { body: '' })).status, 400);
    assert.equal((await app.as(S1).post(path, { body: 'x'.repeat(4001) })).status, 400);
    assert.equal((await app.as(S1).post('/messages/conversations/not-an-id/messages', { body: 'x' })).status, 400);
    assert.equal((await app.as(S1).post('/messages/conversations', { recipientId: '$where' })).status, 400);
  });

  test('clientId makes retries idempotent', async () => {
    const start = await dm(S1, T1, 'first');
    const path = `/messages/conversations/${start.body.conversationId}/messages`;
    const a = await app.as(S1).post(path, { body: 'retry me', clientId: 'c-1' });
    const b = await app.as(S1).post(path, { body: 'retry me', clientId: 'c-1' });
    assert.equal(a.body.message._id, b.body.message._id);
    assert.equal(a.body.message.clientId, 'c-1');
  });

  test('pagination with before/limit and hasMore', async () => {
    const start = await dm(T2, S3, 'm0');
    const cid = start.body.conversationId;
    for (let i = 1; i <= 4; i += 1) await app.as(T2).post(`/messages/conversations/${cid}/messages`, { body: `m${i}` });
    const page1 = await app.as(T2).get(`/messages/conversations/${cid}?limit=2`);
    assert.deepEqual(page1.body.messages.map((m) => m.body), ['m3', 'm4']);
    assert.equal(page1.body.hasMore, true);
    const page2 = await app.as(T2).get(`/messages/conversations/${cid}?limit=200&before=${encodeURIComponent(page1.body.messages[0].createdAt)}`);
    assert.deepEqual(page2.body.messages.map((m) => m.body), ['m0', 'm1', 'm2']);
    assert.equal(page2.body.hasMore, false);
  });

  test('unread counts, read and mute', async () => {
    const start = await dm(T1, S2, 'Please bring your book');
    const cid = start.body.conversationId;
    const list = await app.as(S2).get('/messages/conversations?type=dm');
    assert.equal(list.body.conversations.find((c) => c._id === cid).unreadCount, 1);
    assert.equal((await app.as(S2).post(`/messages/conversations/${cid}/read`)).body.ok, true);
    const after = await app.as(S2).get('/messages/conversations?type=dm');
    assert.equal(after.body.conversations.find((c) => c._id === cid).unreadCount, 0);
    assert.equal((await app.as(S2).post(`/messages/conversations/${cid}/mute`, { muted: true })).status, 200);
    const muted = await app.as(S2).get('/messages/conversations');
    assert.equal(muted.body.conversations.find((c) => c._id === cid).muted, true);
    assert.equal((await app.as(S2).post(`/messages/conversations/${cid}/mute`, { muted: 'yes' })).status, 400);
  });

  test('recipients only lists people I may message, with relations', async () => {
    const res = await app.as(S1).get('/messages/recipients');
    const emails = Object.fromEntries(Object.entries(ids).map(([e, id]) => [id, e]));
    const got = res.body.recipients.map((r) => emails[r._id]);
    assert.ok(got.includes(P1) && got.includes(S2) && got.includes(T1) && got.includes(ADMIN));
    assert.ok(!got.includes(P2) && !got.includes(P3));
    assert.equal(res.body.recipients.find((r) => r._id === ids[P1]).relation, 'parent');
    const search = await app.as(S1).get(`/messages/recipients?q=${encodeURIComponent('(.*a){20}$')}`);
    assert.equal(search.status, 200);
    assert.equal((await app.as(S1).get('/messages/recipients?role=wizard')).status, 400);
  });
});

describe('groups', () => {
  test('student can create a group with classmates, teacher and own parent', async () => {
    const res = await app.as(S1).post('/messages/groups', { name: 'Science project', memberIds: [ids[S2], ids[T1], ids[P1]] });
    assert.equal(res.status, 201);
    assert.equal(res.body.conversation.type, 'group');
    assert.deepEqual(res.body.conversation.admins, [ids[S1]]);
  });

  test('student group with another kid\'s parent is rejected', async () => {
    const res = await app.as(S1).post('/messages/groups', { name: 'Nope', memberIds: [ids[S2], ids[P2]] });
    assert.equal(res.status, 403);
  });

  test('parent group with another parent is rejected', async () => {
    const res = await app.as(P1).post('/messages/groups', { name: 'Parents', memberIds: [ids[T1], ids[P2]] });
    assert.equal(res.status, 403);
  });

  test('group validation and admin-only edits, leave', async () => {
    assert.equal((await app.as(T1).post('/messages/groups', { name: 'x'.repeat(81), memberIds: [ids[S1]] })).status, 400);
    assert.equal((await app.as(T1).post('/messages/groups', { name: 'Ok', memberIds: ['bad'] })).status, 400);
    const g = await app.as(T1).post('/messages/groups', { name: 'Room 1 helpers', memberIds: [ids[S1], ids[S2]] });
    const gid = g.body.conversation._id;
    assert.equal((await app.as(S1).patch(`/messages/groups/${gid}`, { name: 'Hijack' })).status, 403);
    const bad = await app.as(T1).patch(`/messages/groups/${gid}`, { addMemberIds: [ids[P3]] });
    assert.equal(bad.status, 403, 'unrelated parent may not join a group with students');
    const ok = await app.as(T1).patch(`/messages/groups/${gid}`, { name: 'Helpers', addMemberIds: [ids[P1]], removeMemberIds: [ids[S2]] });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.conversation.name, 'Helpers');
    assert.equal(ok.body.conversation.participants.length, 3);
    assert.equal((await app.as(S1).post(`/messages/groups/${gid}/leave`)).body.ok, true);
    assert.equal((await app.as(S1).get(`/messages/conversations/${gid}`)).status, 403);
  });
});

describe('settings, locks and feature gates', () => {
  test('GET /settings returns values, locks, disabled and schema', async () => {
    const res = await app.as(S2).get('/settings');
    assert.equal(res.status, 200);
    assert.equal(res.body.values['delivery.sound'], true);
    assert.ok(res.body.schema.length > 10);
  });

  test('school lock beats parent lock beats user; PATCH on locked key is 403', async () => {
    assert.equal((await app.as(S2).patch('/settings', { 'delivery.sound': false })).status, 200);
    const pc = await app.as(P2).put(`/family/children/${ids[S2]}/controls`, { locked: { 'delivery.sound': true, 'appearance.theme': 'light' }, disabled: [] });
    assert.equal(pc.status, 200);
    let s = await app.as(S2).get('/settings');
    assert.equal(s.body.values['delivery.sound'], true);
    assert.deepEqual(s.body.locks['delivery.sound'], { by: 'parent', value: true });

    const pol = await app.as(ADMIN).put('/admin/policies', { policies: { student: { locked: { 'appearance.theme': 'dark' }, disabled: [] } } });
    assert.equal(pol.status, 200);
    s = await app.as(S2).get('/settings');
    assert.deepEqual(s.body.locks['appearance.theme'], { by: 'school', value: 'dark' });
    assert.equal(s.body.values['appearance.theme'], 'dark');

    assert.equal((await app.as(S2).patch('/settings', { 'appearance.theme': 'system' })).status, 403);
    assert.equal((await app.as(S2).patch('/settings', { 'delivery.sound': false })).status, 403);
    assert.equal((await app.as(S2).patch('/settings', { 'no.such.key': 1 })).status, 400);
    await app.as(ADMIN).put('/admin/policies', { policies: {} });
  });

  test('v1 notification settings map onto new keys', async () => {
    const res = await app.as(T2).patch('/notifications/settings', { messages: false, channel: 'both' });
    assert.equal(res.status, 200);
    assert.equal(res.body.notificationPrefs.messages, false);
    const s = await app.as(T2).get('/settings');
    assert.equal(s.body.values['notifications.messages'], false);
    assert.equal(s.body.values['delivery.email'], true);
  });

  test('featureGate: a disabled page returns 403 from its API', async () => {
    assert.equal((await app.as(S3).get('/events')).status, 200);
    await app.as(P3).put(`/family/children/${ids[S3]}/controls`, { locked: {}, disabled: ['events', 'dm.students'] });
    assert.equal((await app.as(S3).get('/events')).status, 403);
    assert.equal((await dm(S3, S1, 'hey')).status, 403, 'dm.students restriction');
    assert.equal((await app.as(S1).get('/events')).status, 200);
    const pol = await app.as(ADMIN).put('/admin/policies', { policies: { parent: { disabled: ['rewards'] } } });
    assert.equal(pol.body.policies.parent.disabled[0], 'rewards');
    assert.equal((await app.as(P1).get('/rewards')).status, 403);
    assert.equal((await app.as(ADMIN).put('/admin/policies', { policies: { parent: { disabled: ['bogus'] } } })).status, 400);
    await app.as(ADMIN).put('/admin/policies', { policies: {} });
  });

  test('admin policies are admin-only', async () => {
    assert.equal((await app.as(T1).get('/admin/policies')).status, 403);
  });
});

describe('family supervision', () => {
  test('parent lists own children with controls and conversation counts', async () => {
    const res = await app.as(P1).get('/family/children');
    assert.equal(res.status, 200);
    assert.equal(res.body.children.length, 1);
    assert.equal(res.body.children[0]._id, ids[S1]);
    assert.ok(res.body.children[0].conversationCount >= 1);
  });

  test('parent can read own child\'s conversations without marking them read', async () => {
    const start = await dm(T1, S1, 'Great job today!');
    const cid = start.body.conversationId;
    const list = await app.as(P1).get(`/family/children/${ids[S1]}/conversations`);
    assert.ok(list.body.conversations.some((c) => c._id === cid));
    const before = (await app.models.Conversation.findById(cid).lean()).unread[ids[S1]];
    const view = await app.as(P1).get(`/family/children/${ids[S1]}/conversations/${cid}`);
    assert.equal(view.status, 200);
    assert.equal(view.body.messages.at(-1).body, 'Great job today!');
    const afterView = (await app.models.Conversation.findById(cid).lean()).unread[ids[S1]];
    assert.equal(afterView, before);
  });

  test('ownership is enforced on every family endpoint', async () => {
    assert.equal((await app.as(P1).get(`/family/children/${ids[S2]}/conversations`)).status, 403);
    assert.equal((await app.as(P1).get(`/family/children/${ids[S2]}/controls`)).status, 403);
    assert.equal((await app.as(P1).put(`/family/children/${ids[S2]}/controls`, { disabled: ['events'] })).status, 403);
    const s2Convo = await app.models.Conversation.findOne({ participants: ids[S2], type: 'dm' }).lean();
    assert.equal((await app.as(P1).get(`/family/children/${ids[S1]}/conversations/${s2Convo._id}`)).status, 404);
    assert.equal((await app.as(S1).get('/family/children')).status, 403);
    assert.equal((await app.as(P1).get('/family/children/xyz/controls')).status, 400);
  });
});

describe('admin tools', () => {
  test('listUsers escapes search input (no ReDoS / regex injection)', async () => {
    const res = await app.as(ADMIN).get(`/admin/users?q=${encodeURIComponent('.*')}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.users.length, 0);
    const ok = await app.as(ADMIN).get('/admin/users?q=rivera');
    assert.equal(ok.body.users.length, 1);
    assert.equal(ok.body.users[0].firebaseUid, undefined);
  });

  test('classroom CRUD creates teacher threads; guardians link both ways', async () => {
    const newKid = await app.as(ADMIN).post('/admin/users', { email: 's4@test.org', displayName: 'Dev Student', role: 'student' });
    assert.equal(newKid.status, 201);
    const room = await app.as(ADMIN).post('/admin/classrooms', { name: 'Room 3', gradeLevel: '5', teacherId: ids[T2], studentIds: [newKid.body.user._id] });
    assert.equal(room.status, 201);
    assert.equal(room.body.threads, 1);
    const patched = await app.as(ADMIN).patch(`/admin/classrooms/${room.body.classroom._id}`, { addStudentIds: [ids[S3]] });
    assert.equal(patched.body.threads, 0, 'S3 already has a thread with T2');
    const link = await app.as(ADMIN).post(`/admin/users/${newKid.body.user._id}/guardians`, { guardianIds: [ids[P2]], reason: 'Enrollment form on file' });
    assert.equal(link.status, 200);
    const p2 = await app.models.User.findById(ids[P2]).lean();
    assert.ok(p2.children.map(String).includes(newKid.body.user._id));
    assert.equal((await app.as(ADMIN).post(`/admin/users/${newKid.body.user._id}/guardians`, { guardianIds: [ids[T1]], reason: 'Enrollment form on file' })).status, 400);
  });

  test('admin user update that changes classroom ensures teacher threads', async () => {
    const kid = await app.as(ADMIN).post('/admin/users', { email: 's5@test.org', displayName: 'Eli Student', role: 'student' });
    const room1 = await app.models.Classroom.findOne({ name: 'Room 1' }).lean();
    const upd = await app.as(ADMIN).patch(`/admin/users/${kid.body.user._id}`, { classroom: String(room1._id) });
    assert.equal(upd.status, 200);
    const thread = await app.models.Conversation.findOne({ type: 'dm', isSystem: true, participants: { $all: [room1.teacher, kid.body.user._id] } }).lean();
    assert.ok(thread);
    assert.equal((await app.as(ADMIN).patch(`/admin/users/${kid.body.user._id}`, { role: 'pirate' })).status, 400);
  });

  test('roster import reports per-row errors', async () => {
    const res = await app.as(ADMIN).post('/admin/roster/import', { people: [
      { email: 'new.parent@test.org', name: 'New Parent', role: 'parent' },
      { email: 'dup@test.org', name: 'A', role: 'teacher' },
      { email: 'dup@test.org', name: 'B', role: 'teacher' },
    ] });
    assert.equal(res.status, 200);
    assert.equal(res.body.summary.created, 2);
    assert.equal(res.body.errors.length, 1);
    assert.equal(res.body.errors[0].row, 3);
  });
});

describe('health and errors', () => {
  test('health reports db state', async () => {
    const res = await app.call('GET', '/health');
    assert.equal(res.body.ok, true);
    assert.equal(res.body.db, 'connected');
  });

  test('malformed JSON is a 400, unknown API route is 404', async () => {
    const res = await fetch(`${app.base}/api/settings`, { method: 'PATCH', headers: { Authorization: `Bearer demo:${S1}`, 'Content-Type': 'application/json' }, body: '{bad' });
    assert.equal(res.status, 400);
    assert.equal((await app.as(S1).get('/nope')).status, 404);
  });
});
