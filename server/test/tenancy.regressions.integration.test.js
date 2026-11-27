import { bootApp, onboard, ADMIN, T1, S1, S3, P1 } from './helpers/harness.js';
import { allowGeneralSignup, signUpMember, makeContacts } from './helpers/members.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

// Regression tests for the Phase A security review (H1, H2, M2, M4, M5): a second
// organization (B) is seeded directly in the database next to the onboarded org (A).

const ADMIN_B = 'admin@b.org';
const TEACHER_B = 'teacher@b.org';
const STUDENT_B = 'student@b.org';
const M1 = 'joiner@gmail.test';
const M2 = 'friend@gmail.test';
const GENERIC_409 = "This email can't be added to your school.";

describe('Phase A security regressions', () => {
  let app;
  let ids;
  const B = {};

  before(async () => {
    app = await bootApp();
    ({ ids } = await onboard(app));
    const { School, User, Classroom } = app.models;
    B.school = await School.create({ name: 'Other School', type: 'school', onboardingComplete: true });
    const mk = (email, role) => User.create({ email, displayName: email.split('@')[0], role, school: B.school._id, isActive: true });
    B.admin = await mk(ADMIN_B, 'admin');
    B.teacher = await mk(TEACHER_B, 'teacher');
    B.student = await mk(STUDENT_B, 'student');
    B.room = await Classroom.create({ name: 'B Room', gradeLevel: '1', teacher: B.teacher._id, students: [B.student._id], school: B.school._id });
    await User.updateOne({ _id: B.student._id }, { $set: { classroom: B.room._id } });
    await allowGeneralSignup();
    ids[M1] = await signUpMember(app, M1);
    ids[M2] = await signUpMember(app, M2);
  });
  after(async () => {
    await app?.drain();
    await app?.close();
  });

  describe('H1: another organization\'s classroom ids are refused everywhere', () => {
    test('admin createUser / updateUser with a foreign classroom', async () => {
      const create = await app.as(ADMIN).post('/admin/users', { email: 'x@test.org', displayName: 'Xavier', role: 'student', classroom: String(B.room._id) });
      assert.equal(create.status, 404);
      assert.equal(await app.models.User.countDocuments({ email: 'x@test.org' }), 0);
      const patch = await app.as(ADMIN).patch(`/admin/users/${ids[S1]}`, { classroom: String(B.room._id) });
      assert.equal(patch.status, 404);
      assert.equal(await app.models.Conversation.countDocuments({ participants: { $all: [ids[S1], B.teacher._id] } }), 0, 'no cross-org system DM');
    });

    test('events, channels and the legacy broadcast', async () => {
      const eventBody = (classroom) => ({
        title: 'Trip', startsAt: new Date(Date.now() + 1e7).toISOString(), endsAt: new Date(Date.now() + 2e7).toISOString(), classroom,
      });
      const ownRoom = await app.models.Classroom.findOne({ name: 'Room 1' }).lean();
      assert.equal((await app.as(ADMIN).post('/events', eventBody(String(ownRoom._id)))).status, 201, 'own classroom works');
      const event = await app.as(ADMIN).post('/events', eventBody(String(B.room._id)));
      assert.equal(event.status, 400);
      assert.equal(event.body.error, 'Classroom not found.');
      const ownChannel = await app.as(ADMIN).post('/channels', { name: 'Own', audience: { roles: ['student'], classrooms: [String(ownRoom._id)] } });
      assert.equal(ownChannel.status, 201, 'own classroom works');
      const channel = await app.as(ADMIN).post('/channels', { name: 'Leak', audience: { roles: ['student'], classrooms: [String(B.room._id)] } });
      assert.equal(channel.status, 404);
      const broadcast = await app.as(ADMIN).post('/messages/broadcast', { classroomId: String(B.room._id), body: 'from org A' });
      assert.equal(broadcast.status, 404);
      assert.equal(await app.models.Notification.countDocuments({ recipient: B.student._id }), 0);
    });

    test('a channel audience never reaches users of another organization', async () => {
      const { resolveAudienceIds } = await import('../src/services/channelService.js');
      const schoolA = (await app.models.User.findById(ids[ADMIN]).lean()).school;
      const audience = await resolveAudienceIds({ school: schoolA, channel: { audience: { roles: ['student', 'teacher', 'parent'], classrooms: [B.room._id] } } });
      assert.deepEqual(audience, []);
    });

    test('teacher threads never pair a classroom with a student of another organization', async () => {
      const { ensureTeacherThreads } = await import('../src/utils/classroomThreads.js');
      const room = await app.models.Classroom.findOne({ name: 'Room 1' }).lean();
      await app.models.Classroom.updateOne({ _id: room._id }, { $addToSet: { students: B.student._id } });
      await ensureTeacherThreads(room._id);
      assert.equal(await app.models.Conversation.countDocuments({ participants: { $all: [room.teacher, B.student._id] } }), 0);
      await app.models.Classroom.updateOne({ _id: room._id }, { $pull: { students: B.student._id } });
    });

    test('a system DM across organizations still gets the tenant check on every send', async () => {
      const convo = await app.models.Conversation.create({
        type: 'dm', isSystem: true, participants: [ids[S1], B.teacher._id], createdBy: B.teacher._id, school: B.school._id,
      });
      assert.equal((await app.as(S1).post(`/messages/conversations/${convo._id}/messages`, { body: 'hi' })).status, 403);
      assert.equal((await app.as(TEACHER_B).post(`/messages/conversations/${convo._id}/messages`, { body: 'hi' })).status, 403);
    });

    test('new DMs are always filed under the sender\'s organization', async () => {
      const res = await app.as(S1).post('/messages/conversations', { recipientId: ids[T1], body: 'question' });
      const convo = await app.models.Conversation.findById(res.body.conversationId).lean();
      assert.equal(String(convo.school), String((await app.models.User.findById(ids[S1]).lean()).school));
    });
  });

  describe('H2: the org audit log shows only that organization', () => {
    test('no rows from another org, from general accounts, or unstamped rows of outsiders', async () => {
      assert.equal((await app.as(ADMIN_B).post('/admin/users', { email: 'newb@b.org', displayName: 'NewB', role: 'teacher' })).status, 201);
      assert.equal((await app.as(M2).post('/auth/me/deletion-request', {})).status, 202);
      await app.models.AuditLog.collection.insertMany([
        { actor: B.admin._id, action: 'legacy.outsider', at: new Date() },
        { actor: (await app.models.User.findById(ids[ADMIN]).lean())._id, action: 'legacy.insider', at: new Date() },
      ]);
      const page = await app.as(ADMIN).get('/admin/audit?limit=100');
      assert.equal(page.status, 200);
      const actors = page.body.entries.map((e) => String(e.actor?._id));
      assert.ok(!actors.includes(String(B.admin._id)), 'org B rows hidden');
      assert.ok(!actors.includes(ids[M2]), 'member rows hidden');
      assert.ok(page.body.entries.some((e) => e.action === 'legacy.insider'), 'old unstamped rows of own staff still shown');
      assert.ok(!page.body.entries.some((e) => e.action === 'legacy.outsider'));
      const bPage = await app.as(ADMIN_B).get('/admin/audit?limit=100');
      assert.ok(bPage.body.entries.some((e) => e.action === 'user.create'));
      assert.ok(!bPage.body.entries.some((e) => String(e.actor?._id) === ids[ADMIN]));
    });

    test('new audit rows carry the actor\'s school (null for general accounts)', async () => {
      const row = await app.models.AuditLog.findOne({ action: 'user.deletion.request', actor: ids[M2] }).lean();
      assert.equal(row.school, null);
      const bRow = await app.models.AuditLog.findOne({ action: 'user.create', actor: B.admin._id }).lean();
      assert.equal(String(bRow.school), String(B.school._id));
    });
  });

  describe('M4: imports and account creation never reveal the kind of account', () => {
    test('createUser gives the same 409 for a member, another org and an own-org email', async () => {
      for (const email of [M1, STUDENT_B, P1]) {
        const res = await app.as(ADMIN).post('/admin/users', { email, displayName: 'Someone', role: 'parent' });
        assert.equal(res.status, 409, email);
        assert.equal(res.body.error, GENERIC_409);
      }
    });

    test('roster rows for a member and for another org get one generic message', async () => {
      const res = await app.as(ADMIN).post('/admin/roster/import', {
        people: [{ email: M1, name: 'A', role: 'parent' }, { email: STUDENT_B, name: 'B', role: 'student' }],
      });
      assert.deepEqual(res.body.errors.map((e) => e.message), [GENERIC_409, GENERIC_409]);
      assert.equal((await app.models.User.findOne({ email: STUDENT_B }).lean()).displayName, 'student');
    });
  });

  describe('M2 + M5: joining a school by code', () => {
    test('a converted member leaves member chats; a held parent cannot reach the child yet', async () => {
      await makeContacts(app, M1, M2, ids);
      const dm = await app.as(M1).post('/messages/conversations', { recipientId: ids[M2], body: 'before' });
      const code = (await app.as(ADMIN).post('/parent-codes', { studentIds: [ids[S3]] })).body.codes[0].code;
      const redeemed = await app.as(M1).post('/parent-codes/redeem', { code });
      assert.equal(redeemed.status, 200);
      assert.equal(redeemed.body.converted, true);

      const convo = await app.models.Conversation.findById(dm.body.conversationId).lean();
      assert.ok(!convo.participants.map(String).includes(ids[M1]), 'removed from the member DM');
      assert.equal((await app.as(M1).get(`/messages/conversations/${dm.body.conversationId}`)).status, 403);
      assert.ok(!(await app.as(M1).get('/messages/conversations')).body.conversations.some((c) => c._id === dm.body.conversationId));
      assert.equal(await app.models.Contact.countDocuments({ $or: [{ requester: ids[M1] }, { recipient: ids[M1] }] }), 0);

      // M5: the link is held, so no DM, group or recipient entry with the child yet.
      assert.equal((await app.as(M1).post('/messages/conversations', { recipientId: ids[S3], body: 'hi' })).status, 403);
      assert.equal((await app.as(S3).post('/messages/conversations', { recipientId: ids[M1], body: 'hi' })).status, 403);
      const search = await app.as(M1).get('/messages/recipients');
      assert.ok(!search.body.recipients.some((r) => r._id === ids[S3]));
      const group = await app.as(M1).post('/messages/groups', { name: 'Family', memberIds: [ids[S3], ids[T1]] });
      assert.equal(group.status, 403);

      // After the hold ends the family link works as usual.
      await app.models.User.updateOne({ _id: ids[M1] }, { $set: { 'guardianHolds.$[].until': new Date(Date.now() - 1000) } });
      assert.equal((await app.as(M1).post('/messages/conversations', { recipientId: ids[S3], body: 'hi again' })).status, 201);
    });
  });
});
