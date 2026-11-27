import { bootApp, onboard, ADMIN, T1, S1, P1 } from './helpers/harness.js';
import { allowGeneralSignup, signUpMember, makeContacts, OWNER, FLAGGED_TEXT } from './helpers/members.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tenantOf, sameTenant, tenantUserFilter, orgScope, MATCH_NOTHING } from '../src/services/tenancy.js';

const M1 = 'member.one@gmail.test';
const M2 = 'member.two@gmail.test';
const ORG_USERS = [ADMIN, T1, S1, P1];
const SCHOOL = 'a'.repeat(24);

describe('tenancy helpers (pure)', () => {
  test('tenantOf: org id for org roles, "general" for members, null for an org role without a school', () => {
    assert.equal(tenantOf({ role: 'teacher', school: SCHOOL }), SCHOOL);
    assert.equal(tenantOf({ role: 'member' }), 'general');
    assert.equal(tenantOf({ role: 'admin', school: null }), null);
    assert.equal(tenantOf(null), null);
  });

  test('sameTenant never matches across org/general or when a tenant is unknown', () => {
    assert.equal(sameTenant({ role: 'member' }, { role: 'member' }), true);
    assert.equal(sameTenant({ role: 'admin', school: SCHOOL }, { role: 'member' }), false);
    assert.equal(sameTenant({ role: 'admin' }, { role: 'student' }), false);
  });

  test('tenantUserFilter and orgScope are strict', () => {
    assert.deepEqual(tenantUserFilter({ role: 'member' }), { school: null, role: 'member' });
    assert.deepEqual(tenantUserFilter({ role: 'teacher', school: SCHOOL }), { school: SCHOOL, role: { $in: ['student', 'parent', 'teacher', 'admin'] } });
    assert.deepEqual(tenantUserFilter({ role: 'teacher' }), MATCH_NOTHING);
    assert.deepEqual(orgScope(null), MATCH_NOTHING);
    assert.deepEqual(orgScope(SCHOOL), { school: SCHOOL });
  });
});

describe('the tenant wall between an organization and general accounts', () => {
  let app;
  let ids;
  const dm = (from, toId, body = 'hi') => app.as(from).post('/messages/conversations', { recipientId: toId, body });

  before(async () => {
    app = await bootApp();
    ({ ids } = await onboard(app));
    await allowGeneralSignup();
    ids[M1] = await signUpMember(app, M1);
    ids[M2] = await signUpMember(app, M2);
    ids[OWNER] = await signUpMember(app, OWNER);
    await makeContacts(app, M1, M2, ids);
  });
  after(async () => { await app?.close(); });

  test('no org user (student, parent, teacher or admin) can find a member in recipient search', async () => {
    for (const who of ORG_USERS) {
      const res = await app.as(who).get('/messages/recipients?q=member');
      assert.equal(res.status, 200);
      const found = res.body.recipients.map((r) => r._id);
      assert.ok(![ids[M1], ids[M2], ids[OWNER]].some((id) => found.includes(id)), `${who} must not see members`);
    }
  });

  test('a member searching recipients sees only accepted contacts, never org users', async () => {
    const res = await app.as(M1).get('/messages/recipients');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.recipients.map((r) => r._id), [ids[M2]]);
    assert.equal((await app.as(M1).get('/messages/recipients?role=teacher')).status, 400);
  });

  test('no org user can DM a member, staff included', async () => {
    for (const who of ORG_USERS) {
      const res = await dm(who, ids[M1]);
      assert.equal(res.status, 403, `${who} -> member`);
    }
    assert.equal(await app.models.Conversation.countDocuments({ participants: ids[M1], type: 'dm', school: { $ne: null } }), 0);
  });

  test('a member cannot DM any org user', async () => {
    for (const who of ORG_USERS) assert.equal((await dm(M1, ids[who])).status, 403, `member -> ${who}`);
  });

  test('staff cannot put a member in a group and a member cannot add org users', async () => {
    const staffGroup = await app.as(T1).post('/messages/groups', { name: 'Mixed', memberIds: [ids[M1], ids[S1]] });
    const memberGroup = await app.as(M1).post('/messages/groups', { name: 'Mixed', memberIds: [ids[M2], ids[T1]] });
    assert.equal(staffGroup.status, 403);
    assert.equal(memberGroup.status, 403);
  });

  test('a member gets 403 on every organization feature', async () => {
    const paths = ['/channels', '/events', '/documents', '/surveys', '/rewards', '/tickets', '/family/children',
      '/safety/alerts', '/admin/users', '/parent-codes/students', '/messages/moderation'];
    for (const p of paths) assert.equal((await app.as(M1).get(p)).status, 403, p);
    assert.equal((await app.as(M1).get('/messages/conversations')).status, 200, 'messages stay available');
    const org = await app.as(M1).get('/auth/org');
    assert.equal(org.body.org, null, 'a member has no organization');
  });

  test('a member never appears in org admin lists or channel audiences', async () => {
    const { resolveAudienceIds } = await import('../src/services/channelService.js');
    const list = await app.as(ADMIN).get('/admin/users?q=member');
    assert.equal(list.status, 200);
    assert.equal(list.body.users.length, 0);
    const announcements = await app.models.Conversation.findOne({ type: 'channel', 'channel.kind': 'announcement' }).lean();
    const audience = await resolveAudienceIds(announcements);
    assert.ok(audience.length > 0);
    assert.ok(![ids[M1], ids[M2], ids[OWNER]].some((id) => audience.includes(id)));
    const channels = await app.as(ADMIN).get('/channels');
    assert.ok(channels.body.channels.length > 0, 'org channels still work');
  });

  test('an org admin cannot break-glass read a members\' conversation', async () => {
    const started = await dm(M1, ids[M2], 'hello friend');
    assert.equal(started.status, 201);
    const res = await app.as(ADMIN).get(`/messages/conversations/${started.body.conversationId}?reason=${encodeURIComponent('checking a safety concern')}`);
    assert.equal(res.status, 403);
  });

  test('member safety alerts go to the owner with school null and never to org admins', async () => {
    const started = await dm(M1, ids[M2], FLAGGED_TEXT);
    assert.equal(started.status, 201);
    await app.drain();
    const alert = await app.models.SafetyAlert.findOne({ student: ids[M1] }).lean();
    assert.ok(alert, 'member message was scanned');
    assert.equal(alert.school ?? null, null);
    assert.ok(alert.notified.map(String).includes(ids[OWNER]));
    assert.ok(await app.models.Notification.exists({ recipient: ids[OWNER], type: 'safety' }));
    assert.ok(!(await app.models.Notification.exists({ recipient: ids[ADMIN], refId: alert._id })));
    const adminView = await app.as(ADMIN).get('/safety/alerts');
    assert.ok(!adminView.body.alerts.some((a) => a._id === String(alert._id)));
    assert.equal((await app.as(ADMIN).get(`/safety/alerts/${alert._id}`)).status, 404);
  });

  test('org student alerts stay in the org: the owner gets no notification and has no /safety access', async () => {
    await dm(S1, ids[T1], FLAGGED_TEXT);
    await app.drain();
    const alert = await app.models.SafetyAlert.findOne({ student: ids[S1] }).sort({ createdAt: -1 }).lean();
    assert.ok(alert);
    assert.equal(String(alert.school), String((await app.models.User.findById(ids[S1]).lean()).school));
    assert.ok(!alert.notified.map(String).includes(ids[OWNER]));
    assert.equal((await app.as(OWNER).get('/safety/alerts')).status, 403);
  });

  test('roster import refuses an email that belongs to a general account', async () => {
    const res = await app.as(ADMIN).post('/admin/roster/import', {
      people: [
        { email: M1, name: 'Taken Over', role: 'parent' },
        { email: 'kid.new@test.org', name: 'Kid New', role: 'student', grade: '3', guardianEmails: [M2] },
      ],
    });
    assert.equal(res.status, 200);
    const messages = res.body.errors.map((e) => e.message).join(' | ');
    assert.match(messages, /This email can't be added to your school\./);
    const texts = res.body.errors.map((e) => e.message.replace(/^\S+@\S+: /, ''));
    assert.ok(texts.every((t) => t === "This email can't be added to your school."), 'the row error never says what kind of account it is');
    assert.match(messages, new RegExp(M2.replace(/\./g, '\\.')));
    for (const email of [M1, M2]) {
      const user = await app.models.User.findOne({ email }).lean();
      assert.equal(user.role, 'member');
      assert.equal(user.school ?? null, null);
      assert.equal(user.displayName === 'Taken Over', false);
    }
  });

  test('onboarding no longer sweeps school-less accounts into the organization', async () => {
    const res = await app.as(ADMIN).post('/admin/school', { name: 'Saphron Test Elementary' });
    assert.equal(res.status, 200);
    assert.equal((await app.models.User.findById(ids[M1]).lean()).school ?? null, null);
  });
});
