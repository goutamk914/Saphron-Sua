import { bootApp, onboard, ADMIN, T1, T2, S1, S3, P1, P2, P3 } from './helpers/harness.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

let app;
let ids;
let rooms;

before(async () => {
  app = await bootApp();
  ({ ids } = await onboard(app));
  const list = await app.models.Classroom.find().lean();
  rooms = Object.fromEntries(list.map((r) => [r.name, String(r._id)]));
});
after(async () => { await app?.close(); });

const channelsOf = async (email) => (await app.as(email).get('/channels')).body.channels;
const byKind = (list, kind) => list.filter((c) => c.channel.kind === kind);

describe('default channels and audiences', () => {
  test('everyone sees school announcements; PTA excludes nobody but admins post', async () => {
    for (const who of [S1, P1, T1, ADMIN]) {
      const list = await channelsOf(who);
      assert.equal(byKind(list, 'announcement').length, 1, `${who} sees announcements`);
    }
    const pta = byKind(await channelsOf(P1), 'pta')[0];
    assert.equal(pta.channel.postingPolicy, 'managers');
    assert.deepEqual(pta.channel.audience.roles.sort(), ['parent', 'student', 'teacher']);
  });

  test('class channels: students, teachers and parents (via child) of that classroom only', async () => {
    const p1 = byKind(await channelsOf(P1), 'class').map((c) => c.name);
    const p3 = byKind(await channelsOf(P3), 'class').map((c) => c.name);
    const t2 = byKind(await channelsOf(T2), 'class').map((c) => c.name);
    assert.deepEqual(p1, ['Room 1 class']);
    assert.deepEqual(p3, ['Room 2 class']);
    assert.deepEqual(t2, ['Room 2 class']);
    assert.equal(byKind(await channelsOf(ADMIN), 'class').length, 2);
  });
});

describe('posting policies', () => {
  test('admins policy: only school admins may post announcements', async () => {
    const ann = byKind(await channelsOf(T1), 'announcement')[0];
    assert.equal(ann.canPost, false);
    assert.equal((await app.as(T1).post(`/channels/${ann._id}/posts`, { body: 'Hi all' })).status, 403);
    assert.equal((await app.as(P1).post(`/channels/${ann._id}/posts`, { body: 'Hi all' })).status, 403);
    const ok = await app.as(ADMIN).post(`/channels/${ann._id}/posts`, { body: 'School closes early Friday.' });
    assert.equal(ok.status, 201);
    await app.drain();
    const posts = await app.as(P2).get(`/channels/${ann._id}/posts`);
    assert.equal(posts.body.posts.at(-1).body, 'School closes early Friday.');
    assert.equal(await app.models.Notification.countDocuments({ recipient: ids[S3], type: 'announcement' }), 1);
  });

  test('PTA managers: a parent officer can post once listed as manager', async () => {
    const pta = byKind(await channelsOf(ADMIN), 'pta')[0];
    assert.equal((await app.as(P1).post(`/channels/${pta._id}/posts`, { body: 'Bake sale!' })).status, 403);
    const upd = await app.as(ADMIN).patch(`/channels/${pta._id}`, { managerIds: [ids[P1]] });
    assert.equal(upd.status, 200);
    assert.deepEqual(upd.body.channel.channel.managers, [ids[P1]]);
    const post = await app.as(P1).post(`/channels/${pta._id}/posts`, { body: 'Bake sale Friday!' });
    assert.equal(post.status, 201);
    assert.equal((await app.as(P2).post(`/channels/${pta._id}/posts`, { body: 'me too' })).status, 403);
    const asStudent = byKind(await channelsOf(S1), 'pta')[0];
    assert.equal(asStudent.canPost, false);
  });

  test('everyone policy (admin-created, staff audience) lets staff post; students only read; outsiders cannot read', async () => {
    const created = await app.as(ADMIN).post('/channels', {
      name: 'Room 1 chat', kind: 'class', postingPolicy: 'everyone', audience: { roles: ['student', 'teacher'], classrooms: [rooms['Room 1']] },
    });
    assert.equal(created.status, 201);
    const id = created.body.channel._id;
    assert.equal((await app.as(T1).post(`/channels/${id}/posts`, { body: 'hello class' })).status, 201);
    assert.equal((await app.as(S1).post(`/channels/${id}/posts`, { body: 'hello class' })).status, 403, 'students never post to other families via "everyone"');
    assert.equal((await app.as(S3).get(`/channels/${id}/posts`)).status, 403);
    assert.equal((await app.as(P1).get(`/channels/${id}/posts`)).status, 403, 'parents not in roles');
  });
});

describe('channel management', () => {
  test('teachers may only create channels for their own classrooms', async () => {
    const res = await app.as(T1).post('/channels', { name: 'Sneaky', kind: 'class', audience: { classrooms: [rooms['Room 2']] } });
    assert.equal(res.status, 403);
    assert.equal((await app.as(T1).post('/channels', { name: 'Whole school', kind: 'announcement' })).status, 403);
    assert.equal((await app.as(P1).post('/channels', { name: 'Parents', kind: 'pta' })).status, 403);
  });

  test('input validation on create', async () => {
    assert.equal((await app.as(ADMIN).post('/channels', { name: 'x', kind: 'party' })).status, 400);
    assert.equal((await app.as(ADMIN).post('/channels', { name: 'x', audience: { roles: ['alien'] } })).status, 400);
    assert.equal((await app.as(ADMIN).post('/channels', { name: '' })).status, 400);
  });

  test('admin can delete a channel', async () => {
    const c = await app.as(ADMIN).post('/channels', { name: 'Temp', kind: 'announcement', postingPolicy: 'admins' });
    assert.equal((await app.as(T1).del(`/channels/${c.body.channel._id}`)).status, 403);
    assert.equal((await app.as(ADMIN).del(`/channels/${c.body.channel._id}`)).body.ok, true);
    assert.equal((await app.as(ADMIN).get(`/channels/${c.body.channel._id}/posts`)).status, 404);
  });

  test('channels appear in conversations only with type=channel', async () => {
    const def = await app.as(P1).get('/messages/conversations');
    assert.ok(def.body.conversations.every((c) => c.type !== 'channel'));
    const ch = await app.as(P1).get('/messages/conversations?type=channel');
    assert.ok(ch.body.conversations.length >= 3);
  });
});

describe('v1 broadcast', () => {
  test('posts into the classroom class channel', async () => {
    const res = await app.as(T2).post('/messages/broadcast', { classroomId: rooms['Room 2'], subject: 'Field trip', body: 'Bring a lunch.' });
    assert.equal(res.status, 201);
    const channel = await app.models.Conversation.findById(res.body.conversationId).lean();
    assert.equal(channel.channel.kind, 'class');
    const posts = await app.as(P3).get(`/channels/${res.body.conversationId}/posts`);
    assert.ok(posts.body.posts.at(-1).body.includes('Bring a lunch.'));
    assert.equal((await app.as(T1).post('/messages/broadcast', { classroomId: rooms['Room 2'], body: 'x' })).status, 403);
  });

  test('creates the class channel when missing', async () => {
    await app.models.Conversation.deleteMany({ type: 'channel', 'channel.kind': 'class', 'channel.audience.classrooms': rooms['Room 1'] });
    const res = await app.as(T1).post('/messages/broadcast', { classroomId: rooms['Room 1'], body: 'Quiz tomorrow' });
    assert.equal(res.status, 201);
    const list = byKind(await channelsOf(S1), 'class');
    assert.ok(list.some((c) => c._id === res.body.conversationId));
  });

  test('channels feature gate', async () => {
    await app.as(ADMIN).put('/admin/policies', { policies: { student: { disabled: ['announcements'] } } });
    assert.equal((await app.as(S1).get('/channels')).status, 403);
    await app.as(ADMIN).put('/admin/policies', { policies: {} });
    assert.equal((await app.as(S1).get('/channels')).status, 200);
  });
});
