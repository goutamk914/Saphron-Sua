import { bootApp, onboard, ADMIN, T1, S1, P1 } from './helpers/harness.js';
import { allowGeneralSignup, signUpMember, makeContacts, OWNER, FLAGGED_TEXT } from './helpers/members.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { shouldBeOwner } from '../src/services/platform/owners.js';
import { PLATFORM_PAGE_SIZE } from '../src/services/platform/users.js';

const M1 = 'plain.member@gmail.test';
const M2 = 'other.member@gmail.test';
const EXTRA_USERS = 60;
const REASON = 'Spam reports from several members';

describe('platform owner flag (pure)', () => {
  const list = ['owner@x.test'];
  const member = { role: 'member', email: 'owner@x.test', isActive: true };
  const google = { email: 'owner@x.test', emailVerified: true, signInProvider: 'google.com' };
  test('only a verified, listed, active general account is the owner', () => {
    assert.equal(shouldBeOwner(member, google, list), true);
    assert.equal(shouldBeOwner(member, { ...google, signInProvider: 'password' }, list), true);
    assert.equal(shouldBeOwner(member, { ...google, emailVerified: false }, list), false, 'unverified');
    assert.equal(shouldBeOwner({ ...member, role: 'admin' }, google, list), false, 'org admin');
    assert.equal(shouldBeOwner({ ...member, email: 'b@x.test' }, { ...google, email: 'b@x.test' }, list), false, 'not listed');
    assert.equal(shouldBeOwner({ ...member, isActive: false }, google, list), false, 'inactive');
  });

  test('L6: only Google or email/password sign-ins can carry the owner flag', () => {
    for (const signInProvider of ['microsoft.com', 'phone', 'anonymous', 'custom', '']) {
      assert.equal(shouldBeOwner(member, { ...google, signInProvider }, list), false, signInProvider || 'none');
    }
    assert.equal(shouldBeOwner(member, { email: 'owner@x.test', emailVerified: true, demo: true, signInProvider: 'demo' }, list), true, 'demo (DEMO_MODE only)');
  });
});

describe('platform console API', () => {
  let app;
  let ids;
  let env;
  let orgId;

  before(async () => {
    app = await bootApp();
    ({ ids } = await onboard(app));
    env = await allowGeneralSignup();
    for (const email of [OWNER, M1, M2]) ids[email] = await signUpMember(app, email);
    orgId = String((await app.models.User.findById(ids[ADMIN]).lean()).school);
    const extra = Array.from({ length: EXTRA_USERS }, (_, i) => ({
      email: `bulk${i}@test.org`, displayName: `Bulk ${i}`, role: 'student', school: orgId,
    }));
    await app.models.User.insertMany(extra);
  });
  after(async () => { await app?.close(); });

  test('the listed owner gets platformRole "owner" at sign-in; nobody else does, and delisting revokes it', async () => {
    assert.equal((await app.as(OWNER).get('/auth/me')).body.user.platformRole, 'owner');
    assert.equal((await app.as(M1).get('/auth/me')).body.user.platformRole, null);
    assert.equal((await app.models.User.findById(ids[ADMIN]).lean()).platformRole, undefined);
    const saved = env.platformOwnerEmails;
    try {
      env.platformOwnerEmails = [];
      assert.equal((await app.as(OWNER).get('/auth/me')).body.user.platformRole, null);
      assert.equal((await app.as(OWNER).get('/platform/users')).status, 403);
    } finally {
      env.platformOwnerEmails = saved;
    }
    assert.equal((await app.as(OWNER).get('/auth/me')).body.user.platformRole, 'owner');
    assert.ok(await app.models.AuditLog.exists({ action: 'platform.owner.revoke', targetId: ids[OWNER] }));
  });

  test('non-owners get 403 on every platform endpoint', async () => {
    for (const who of [M1, ADMIN, T1, S1, P1]) {
      assert.equal((await app.as(who).get('/platform/users')).status, 403, who);
      assert.equal((await app.as(who).get('/platform/orgs')).status, 403, who);
      assert.equal((await app.as(who).post(`/platform/users/${ids[M2]}/deactivate`, { reason: REASON })).status, 403, who);
    }
  });

  test('the owner sees users from the organization and general accounts, 50 per page with a cursor', async () => {
    const first = await app.as(OWNER).get('/platform/users');
    assert.equal(first.status, 200);
    assert.equal(first.body.users.length, PLATFORM_PAGE_SIZE);
    assert.ok(first.body.nextCursor);
    const second = await app.as(OWNER).get(`/platform/users?cursor=${first.body.nextCursor}`);
    const all = [...first.body.users, ...second.body.users];
    assert.equal(new Set(all.map((u) => u._id)).size, all.length, 'pages do not overlap');
    const emails = all.map((u) => u.email);
    for (const email of [ADMIN, T1, S1, P1, M1, M2, OWNER]) assert.ok(emails.includes(email), email);
    const admin = all.find((u) => u.email === ADMIN);
    assert.deepEqual(admin.org, { _id: orgId, name: 'Saphron Test Elementary' });
    assert.ok(!('firebaseUid' in admin) && !('settings' in admin) && !('children' in admin));
  });

  test('filters: general accounts, one org, role, status and an escaped search', async () => {
    const general = await app.as(OWNER).get('/platform/users?org=general');
    assert.deepEqual(new Set(general.body.users.map((u) => u.role)), new Set(['member']));
    const org = await app.as(OWNER).get(`/platform/users?org=${orgId}&role=teacher`);
    assert.deepEqual(org.body.users.map((u) => u.email).sort(), [T1, 't2@test.org'].sort());
    const search = await app.as(OWNER).get('/platform/users?q=Ava');
    assert.deepEqual(search.body.users.map((u) => u.email), [S1]);
    const regex = await app.as(OWNER).get(`/platform/users?q=${encodeURIComponent('.*')}`);
    assert.equal(regex.status, 200);
    assert.equal(regex.body.users.length, 0, 'search text is matched literally');
    assert.equal((await app.as(OWNER).get('/platform/users?status=bogus')).status, 400);
    assert.equal((await app.as(OWNER).get('/platform/users?cursor=nope')).status, 400);
  });

  test('the owner has no message access anywhere', async () => {
    const convo = await app.as(S1).post('/messages/conversations', { recipientId: ids[T1], body: 'homework question' });
    const id = convo.body.conversationId;
    assert.equal((await app.as(OWNER).get(`/messages/conversations/${id}?reason=${encodeURIComponent('owner wants to read this')}`)).status, 403);
    assert.equal((await app.as(OWNER).get(`/platform/conversations/${id}`)).status, 404);
    assert.equal((await app.as(OWNER).get('/safety/alerts')).status, 403);
    assert.equal((await app.as(OWNER).get('/admin/users')).status, 403);
    const detail = await app.as(OWNER).get(`/platform/users/${ids[S1]}`);
    assert.equal(detail.status, 200);
    assert.ok(!JSON.stringify(detail.body).includes('homework'));
  });

  test('deactivate and reactivate need a reason and are audited', async () => {
    assert.equal((await app.as(OWNER).post(`/platform/users/${ids[M2]}/deactivate`, {})).status, 400);
    const off = await app.as(OWNER).post(`/platform/users/${ids[M2]}/deactivate`, { reason: REASON });
    assert.equal(off.status, 200);
    assert.equal(off.body.user.isActive, false);
    assert.equal((await app.as(M2).get('/auth/me')).status, 403);
    const on = await app.as(OWNER).post(`/platform/users/${ids[M2]}/reactivate`, { reason: 'Appeal accepted' });
    assert.equal(on.status, 200);
    assert.equal((await app.as(M2).get('/auth/me')).status, 200);
    const rows = await app.models.AuditLog.find({ actor: ids[OWNER], targetId: ids[M2] }).lean();
    assert.ok(rows.some((r) => r.action === 'platform.user.deactivate' && r.reason === REASON));
    assert.ok(rows.some((r) => r.action === 'platform.user.reactivate' && r.reason === 'Appeal accepted'));
    assert.equal((await app.as(OWNER).post(`/platform/users/${ids[OWNER]}/deactivate`, { reason: REASON })).status, 409);
  });

  test('the owner cannot leave an organization without an active admin', async () => {
    const res = await app.as(OWNER).post(`/platform/users/${ids[ADMIN]}/deactivate`, { reason: REASON });
    assert.equal(res.status, 409);
  });

  test('org admins never see the owner\'s actions in their audit log', async () => {
    const page = await app.as(ADMIN).get('/admin/audit?limit=100');
    assert.equal(page.status, 200);
    assert.ok(!page.body.entries.some((e) => /^(platform|contact|account)\./.test(e.action)));
  });

  test('orgs are listed with counts, plus the general-account totals', async () => {
    const res = await app.as(OWNER).get('/platform/orgs');
    assert.equal(res.status, 200);
    assert.equal(res.body.orgs.length, 1);
    assert.equal(res.body.orgs[0].counts.byRole.student, 3 + EXTRA_USERS);
    assert.equal(res.body.general.total, 3);
  });

  test('the reports queue holds contact reports and general-account safety alerts, without message text', async () => {
    const contactId = await makeContacts(app, M1, M2, ids);
    await app.as(M2).post(`/contacts/${contactId}/report`, { reason: 'Rude messages' });
    await app.as(M1).post('/messages/conversations', { recipientId: ids[M2], body: FLAGGED_TEXT });
    await app.as(S1).post('/messages/conversations', { recipientId: ids[T1], body: FLAGGED_TEXT });
    await app.drain();
    const res = await app.as(OWNER).get('/platform/reports');
    assert.equal(res.status, 200);
    const kinds = res.body.reports.map((r) => r.kind);
    assert.ok(kinds.includes('contact') && kinds.includes('safety'));
    const safety = res.body.reports.filter((r) => r.kind === 'safety');
    assert.ok(safety.every((r) => r.account.role === 'member'), 'no org student alerts');
    assert.ok(!JSON.stringify(res.body).includes('little secret'), 'no message text');
    const patched = await app.as(OWNER).patch(`/platform/reports/${safety[0]._id}`, { kind: 'safety', status: 'reviewed' });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.report.status, 'reviewed');
    const orgAlert = await app.models.SafetyAlert.findOne({ student: ids[S1] }).lean();
    assert.equal((await app.as(OWNER).patch(`/platform/reports/${orgAlert._id}`, { kind: 'safety', status: 'dismissed' })).status, 404);
    assert.ok(await app.models.AuditLog.exists({ action: 'platform.report.update', actor: ids[OWNER] }));
  });

  test('general-account deletion requests go to the owner, not the org admins', async () => {
    assert.equal((await app.as(M2).post('/auth/me/deletion-request', {})).status, 202);
    await app.drain();
    assert.ok(await app.models.Notification.exists({ recipient: ids[OWNER], title: 'Account deletion requested' }));
    assert.ok(!(await app.models.Notification.exists({ recipient: ids[ADMIN], refId: ids[M2] })));
    const adminList = await app.as(ADMIN).get('/admin/deletion-requests');
    assert.ok(!adminList.body.requests.some((r) => r.user._id === ids[M2]));
    const ownerList = await app.as(OWNER).get('/platform/deletion-requests?status=pending');
    const row = ownerList.body.requests.find((r) => r.user._id === ids[M2]);
    assert.ok(row);
    assert.equal((await app.as(ADMIN).post(`/admin/deletion-requests/${row._id}`, { action: 'approve' })).status, 404);
    const decided = await app.as(OWNER).post(`/platform/deletion-requests/${row._id}`, { action: 'approve' });
    assert.equal(decided.status, 200);
    assert.equal((await app.models.User.findById(ids[M2]).lean()).displayName, 'Deleted user');
  });

  test('every platform call is audited', async () => {
    const before = await app.models.AuditLog.countDocuments({ actor: ids[OWNER], action: /^platform\./ });
    await app.as(OWNER).get('/platform/users');
    await app.as(OWNER).get(`/platform/users/${ids[T1]}`);
    await app.as(OWNER).get('/platform/orgs');
    await app.as(OWNER).get('/platform/reports');
    assert.equal(await app.models.AuditLog.countDocuments({ actor: ids[OWNER], action: /^platform\./ }), before + 4);
  });
});
