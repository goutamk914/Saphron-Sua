import { bootApp, onboard, T1, P1 } from './helpers/harness.js';
import { allowGeneralSignup } from './helpers/members.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseBirthDate, ageOn, lockoutEmail, MIN_AGE, AGE_MESSAGES } from '../src/services/accounts/ageGate.js';

const NOW = new Date(Date.UTC(2026, 10, 26));
const isoYearsAgo = (years, dayOffset = 0) => {
  const d = new Date();
  const shifted = new Date(Date.UTC(d.getUTCFullYear() - years, d.getUTCMonth(), d.getUTCDate() + dayOffset));
  return shifted.toISOString().slice(0, 10);
};

describe('age helpers (pure)', () => {
  test('parseBirthDate accepts only real YYYY-MM-DD dates in the past', () => {
    assert.deepEqual(parseBirthDate('2000-02-29', NOW), { year: 2000, month: 2, day: 29 });
    for (const bad of ['2001-02-29', '2000-13-01', '01/02/2000', '', 20000101, '2030-01-01', '1800-01-01']) {
      assert.throws(() => parseBirthDate(bad, NOW), (err) => err.status === 400, String(bad));
    }
  });

  test('L4: lockouts key on the lowercased address without a +tag', () => {
    assert.equal(lockoutEmail(' Kid.Name+school2@Gmail.com '), 'kid.name@gmail.com');
    assert.equal(lockoutEmail('kid@x.test'), 'kid@x.test');
    assert.equal(lockoutEmail('+only@x.test'), '@x.test');
  });

  test('ageOn counts whole years and the 13th birthday itself passes', () => {
    assert.equal(ageOn({ year: 2013, month: 11, day: 26 }, NOW), MIN_AGE);
    assert.equal(ageOn({ year: 2013, month: 11, day: 27 }, NOW), MIN_AGE - 1);
  });
});

describe('the age gate for general accounts', () => {
  let app;
  const ADULT = 'adult.member@gmail.test';
  const YOUNG = 'young.member@gmail.test';
  const ADULT_DOB = '2001-03-04';

  before(async () => {
    app = await bootApp();
    await onboard(app);
    await allowGeneralSignup();
  });
  after(async () => { await app?.close(); });

  test('before the age is confirmed only /auth/me, /auth/me/age and the deletion request work', async () => {
    const me = await app.as(ADULT).get('/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.needsAgeCheck, true);
    assert.equal(me.body.user.needsAgeCheck, true);
    assert.equal(me.body.user.role, 'member');
    for (const p of ['/messages/conversations', '/dashboard', '/contacts', '/notifications', '/settings', '/auth/org']) {
      const res = await app.as(ADULT).get(p);
      assert.equal(res.status, 403, p);
      assert.equal(res.body.needsAgeCheck, true, p);
      assert.equal(res.body.error, AGE_MESSAGES.NEEDS_CHECK);
    }
    assert.equal((await app.as(ADULT).patch('/auth/me', { displayName: 'New' })).status, 403);
    assert.equal((await app.as(ADULT).post('/parent-codes/redeem', { code: 'AAAA-AAAA-AAAA' })).status, 403);
  });

  test('13 or older is confirmed and the date of birth is never stored', async () => {
    assert.equal((await app.as(ADULT).post('/auth/me/age', { birthDate: 'March 4' })).status, 400);
    const res = await app.as(ADULT).post('/auth/me/age', { birthDate: ADULT_DOB });
    assert.equal(res.status, 200);
    assert.equal(res.body.confirmed, true);
    assert.equal(res.body.needsAgeCheck, false);
    const doc = await app.models.User.findOne({ email: ADULT }).lean();
    assert.ok(doc.ageConfirmedAt instanceof Date);
    const audits = await app.models.AuditLog.find({ actor: doc._id }).lean();
    const stored = JSON.stringify([doc, audits]);
    assert.ok(!stored.includes(ADULT_DOB) && !stored.includes('2001-03'), 'no birth date at rest');
    assert.ok(audits.some((a) => a.action === 'account.age.confirmed'));
    assert.equal((await app.as(ADULT).get('/messages/conversations')).status, 200);
    const again = await app.as(ADULT).post('/auth/me/age', { birthDate: ADULT_DOB });
    assert.equal(again.body.confirmed, true, 'idempotent');
  });

  test('under 13: the account is removed and the email is locked out for 30 days', async () => {
    assert.equal((await app.as(YOUNG).get('/auth/me')).body.needsAgeCheck, true);
    const res = await app.as(YOUNG).post('/auth/me/age', { birthDate: isoYearsAgo(MIN_AGE, 1) });
    assert.equal(res.status, 200);
    assert.equal(res.body.confirmed, false);
    assert.equal(res.body.removed, true);
    assert.match(res.body.message, /through your school/);
    assert.equal(await app.models.User.countDocuments({ email: YOUNG }), 0, 'hard-deleted (nothing was attached)');
    const lockouts = await app.models.AgeLockout.find().lean();
    assert.equal(lockouts.length, 1);
    assert.ok(!JSON.stringify(lockouts).includes(YOUNG), 'only an HMAC of the email is kept');
    const days = (lockouts[0].expiresAt - Date.now()) / (24 * 3600e3);
    assert.ok(days > 29.9 && days <= 30, `lockout ${days} days`);

    const retry = await app.as(YOUNG).get('/auth/me');
    assert.equal(retry.status, 403);
    assert.equal(retry.body.error, AGE_MESSAGES.LOCKED);
    assert.equal(await app.models.User.countDocuments({ email: YOUNG }), 0);
    const tagged = await app.as('Young.Member+again@gmail.test').get('/auth/me');
    assert.equal(tagged.status, 403, 'a +tag variant of the same address is locked out too');
    assert.equal(tagged.body.error, AGE_MESSAGES.LOCKED);
  });

  test('after the lockout expires the email may sign up again', async () => {
    await app.models.AgeLockout.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const me = await app.as(YOUNG).get('/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.needsAgeCheck, true);
  });

  test('organization accounts are never age-gated and cannot use the age endpoint', async () => {
    assert.equal((await app.as(P1).get('/messages/conversations')).status, 200);
    const me = await app.as(T1).get('/auth/me');
    assert.equal(me.body.needsAgeCheck, false);
    assert.equal((await app.as(T1).post('/auth/me/age', { birthDate: ADULT_DOB })).status, 400);
  });
});
