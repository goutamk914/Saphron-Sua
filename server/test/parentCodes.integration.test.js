import { bootApp, onboard, NO_LIMITS, ADMIN, T1, S1, S2, S3, P1, P3 } from './helpers/harness.js';
import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { env } from '../src/config/env.js';
import {
  normalizeCode, formatCode, generateCode, CODE_ALPHABET, CODE_LENGTH, INVALID_CODE,
} from '../src/services/accounts/parentCodes.js';

const NEW_PARENT = 'new.parent@gmail.test';
const SECOND_PARENT = 'second.parent@gmail.test';
const OTHER_PENDING = 'other.member@gmail.test';
const ADULT_BIRTH_DATE = '1985-04-02';

describe('parent access code helpers (pure)', () => {
  test('generated codes use only the unambiguous alphabet at the right length', () => {
    for (let i = 0; i < 200; i++) {
      const code = generateCode();
      assert.equal(code.length, CODE_LENGTH);
      assert.ok([...code].every((c) => CODE_ALPHABET.includes(c)));
    }
  });

  test('normalizeCode accepts dashes, spaces and lowercase, and rejects anything else', () => {
    assert.equal(normalizeCode('abcd-efgh jkmn'), 'ABCDEFGHJKMN');
    assert.equal(normalizeCode('ABCD-EFGH-JKM'), null, 'too short');
    assert.equal(normalizeCode('ABCD-EFGH-JKM0'), null, '0 is not in the alphabet');
    assert.equal(normalizeCode(12), null);
    assert.equal(normalizeCode('x'.repeat(100)), null);
    assert.equal(formatCode('ABCDEFGHJKMN'), 'ABCD-EFGH-JKMN');
  });
});

describe('parent access codes', () => {
  let app;
  let ids;
  const issueFor = async (who, studentEmails) => app.as(who).post('/parent-codes', { studentIds: studentEmails.map((e) => ids[e]) });
  const codeFor = async (studentEmail) => (await issueFor(ADMIN, [studentEmail])).body.codes[0].code;
  const redeem = (who, code) => app.as(who).post('/parent-codes/redeem', { code });
  // A new sign-in is a general (member) account; it confirms its age before using anything.
  const signUpPending = async (email) => {
    const me = await app.as(email).get('/auth/me');
    assert.equal(me.body.user.role, 'member', `${email} starts as a general account`);
    if (me.body.needsAgeCheck) {
      const age = await app.as(email).post('/auth/me/age', { birthDate: ADULT_BIRTH_DATE });
      assert.equal(age.body.confirmed, true);
    }
  };

  before(async () => {
    app = await bootApp();
    ({ ids } = await onboard(app));
  });
  after(async () => { await app?.close(); });
  afterEach(() => { env.allowSelfSignup = false; });

  test('teachers list only their own students; students and parents cannot list or issue', async () => {
    const t1 = await app.as(T1).get('/parent-codes/students');
    assert.equal(t1.status, 200);
    const names = t1.body.students.map((s) => s.displayName).sort();
    assert.deepEqual(names, ['Ava Student', 'Ben Student']);
    assert.ok(t1.body.students.every((s) => s.activeCodeExpiresAt === null && !('code' in s)));
    for (const who of [S1, P1]) {
      assert.equal((await app.as(who).get('/parent-codes/students')).status, 403);
      assert.equal((await issueFor(who, [S1])).status, 403);
    }
  });

  test('a teacher cannot issue a code for a student outside their classroom', async () => {
    const res = await issueFor(T1, [S3]);
    assert.equal(res.status, 403);
    assert.equal(await app.models.ParentCode.countDocuments({ student: ids[S3] }), 0);
  });

  test('issuing returns the plaintext once, stores only a hash, and audits', async () => {
    const res = await issueFor(T1, [S1, S2]);
    assert.equal(res.status, 201);
    assert.equal(res.body.codes.length, 2);
    for (const c of res.body.codes) assert.match(c.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const stored = await app.models.ParentCode.find({ student: ids[S1] }).lean();
    const raw = res.body.codes.find((c) => String(c.studentId) === ids[S1]).code;
    assert.ok(stored.every((s) => !JSON.stringify(s).includes(raw.replace(/-/g, ''))), 'no plaintext at rest');
    const listed = await app.as(T1).get('/parent-codes/students');
    assert.ok(listed.body.students.every((s) => s.activeCodeExpiresAt));
    assert.ok(await app.models.AuditLog.exists({ action: 'parent_code.issue' }));
  });

  test('a general account has no school content until it redeems a code, then becomes that school\'s parent', async () => {
    env.allowSelfSignup = true;
    await signUpPending(NEW_PARENT);
    assert.equal((await app.as(NEW_PARENT).get('/channels')).status, 403, 'a general account sees no school channels');
    const code = await codeFor(S3);

    const res = await redeem(NEW_PARENT, code.toLowerCase().replace(/-/g, ' '));
    await app.drain();

    assert.equal(res.status, 200);
    assert.equal(res.body.activated, true);
    assert.equal(res.body.converted, true);
    assert.equal(res.body.child.displayName, 'Cara Student');
    const me = await app.as(NEW_PARENT).get('/auth/me');
    assert.equal(me.body.user.pendingApproval, false);
    assert.equal(me.body.user.role, 'parent');
    const parent = await app.models.User.findOne({ email: NEW_PARENT }).lean();
    const student = await app.models.User.findById(ids[S3]).lean();
    assert.ok(parent.children.map(String).includes(ids[S3]));
    assert.ok(student.guardians.map(String).includes(String(parent._id)));
    assert.equal(String(parent.school), String(student.school), 'joined the child\'s school');
    assert.ok(await app.models.AuditLog.exists({ action: 'parent_code.redeem', targetId: String(parent._id) }));
  });

  test('a child who already has a guardian: the existing guardian is told and the new link is held', async () => {
    const parent = await app.models.User.findOne({ email: NEW_PARENT }).lean();
    assert.ok(parent.guardianHolds.some((h) => String(h.child) === ids[S3]), 'family view held');
    const told = await app.models.Notification.findOne({ recipient: ids[P3], type: 'account' }).lean();
    assert.ok(told, 'existing guardian notified');
    const family = await app.as(NEW_PARENT).get(`/family/children/${ids[S3]}/conversations`);
    assert.notEqual(family.status, 200, 'held guardian cannot read the child\'s chats yet');
  });

  test('a first guardian linked by code is also held (a lost slip never opens chats instantly)', async () => {
    env.allowSelfSignup = true;
    const imported = await app.as(ADMIN).post('/admin/roster/import', { people: [{ email: 'dee@test.org', name: 'Dee Student', role: 'student', grade: '3', classroom: 'Room 1' }] });
    assert.equal(imported.status, 200);
    const dee = await app.models.User.findOne({ email: 'dee@test.org' }).lean();
    assert.equal((dee.guardians || []).length, 0);
    const code = (await app.as(ADMIN).post('/parent-codes', { studentIds: [String(dee._id)] })).body.codes[0].code;
    await signUpPending('first.guardian@gmail.test');

    const res = await redeem('first.guardian@gmail.test', code);
    await app.drain();

    assert.equal(res.status, 200);
    const parent = await app.models.User.findOne({ email: 'first.guardian@gmail.test' }).lean();
    assert.ok(parent.guardianHolds.some((h) => String(h.child) === String(dee._id)));
    assert.ok(await app.models.Notification.exists({ recipient: ids[ADMIN], type: 'account' }), 'admins told');
  });

  test('a code works once: reusing it fails with the generic message', async () => {
    env.allowSelfSignup = true;
    const code = await codeFor(S2);
    await signUpPending(SECOND_PARENT);
    assert.equal((await redeem(SECOND_PARENT, code)).status, 200);
    await signUpPending(OTHER_PENDING);
    const again = await redeem(OTHER_PENDING, code);
    assert.equal(again.status, 400);
    assert.equal(again.body.error, INVALID_CODE);
    const stillMember = await app.models.User.findOne({ email: OTHER_PENDING }).lean();
    assert.equal(stillMember.role, 'member');
  });

  test('wrong, malformed, revoked and expired codes are all rejected the same way', async () => {
    env.allowSelfSignup = true;
    const revoked = await codeFor(S1);
    await codeFor(S1); // re-issuing revokes the earlier code
    const expired = await codeFor(S2);
    await app.models.ParentCode.updateMany({ student: ids[S2], usedAt: null, revokedAt: null }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    for (const bad of ['AAAA-AAAA-AAAA', 'nope', '', revoked, expired]) {
      const res = await redeem(OTHER_PENDING, bad);
      assert.equal(res.status, 400, `rejects ${bad}`);
      assert.equal(res.body.error, INVALID_CODE);
    }
    assert.equal((await app.models.User.findOne({ email: OTHER_PENDING }).lean()).role, 'member');
  });

  test('a parent already linked to the child gets a 409 and the code is not used up', async () => {
    const code = await codeFor(S1);
    const res = await redeem(P1, code);
    assert.equal(res.status, 409);
    assert.equal(await app.models.ParentCode.countDocuments({ student: ids[S1], usedAt: { $ne: null } }), 0);
  });

  test('an active parent can add another child with a code (no approval change)', async () => {
    const code = await codeFor(S2);
    const res = await redeem(P1, code);
    assert.equal(res.status, 200);
    assert.equal(res.body.activated, false);
    const p1 = await app.models.User.findById(ids[P1]).lean();
    assert.ok(p1.children.map(String).includes(ids[S2]));
  });

  test('students, teachers and admins cannot redeem codes', async () => {
    const code = await codeFor(S3);
    for (const who of [S1, T1, ADMIN]) assert.equal((await redeem(who, code)).status, 403);
    assert.equal(await app.models.ParentCode.countDocuments({ student: ids[S3], usedAt: null, revokedAt: null }), 1);
  });

  test('revoking a student\'s outstanding code makes it unusable', async () => {
    env.allowSelfSignup = true;
    const code = await codeFor(S3);
    const res = await app.as(ADMIN).del(`/parent-codes/students/${ids[S3]}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.revoked, 1);
    assert.equal((await redeem(OTHER_PENDING, code)).status, 400);
  });
});

describe('parent access code brute-force limit', () => {
  let app;
  before(async () => {
    app = await bootApp({ limits: { ...NO_LIMITS, parentCodeFailures: 3 } });
    await onboard(app);
  });
  after(async () => { await app?.close(); });

  test('an account is locked out after repeated wrong codes', async () => {
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await app.as(P1).post('/parent-codes/redeem', { code: 'AAAA-AAAA-AAAA' })).status);
    assert.deepEqual(statuses, [400, 400, 400, 429, 429]);
  });
});
