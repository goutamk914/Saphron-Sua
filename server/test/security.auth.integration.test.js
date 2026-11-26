import { bootApp, onboard, ADMIN, T1, S1, P1 } from './helpers/harness.js';
import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';

let app;
let ids;
let env;
let resolveUser;
let AUTH_MESSAGES;

before(async () => {
  app = await bootApp();
  ({ ids } = await onboard(app));
  ({ env } = await import('../src/config/env.js'));
  ({ resolveUser, AUTH_MESSAGES } = await import('../src/middleware/auth.js'));
});
after(async () => { await app?.close(); });

const firebaseIdentity = (overrides) => ({ uid: 'uid-x', email: 'x@test.org', name: '', picture: '', emailVerified: true, signInProvider: 'password', ...overrides });

async function rejection(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection');
}

describe('C-1: account takeover via unverified email', () => {
  test('identityFromDecoded carries emailVerified, signInProvider and exp', async () => {
    // Arrange
    const { identityFromDecoded } = await import('../src/middleware/auth.js');
    // Act
    const identity = identityFromDecoded({ uid: 'u1', email: 'A@B.org', email_verified: true, exp: 123, firebase: { sign_in_provider: 'google.com' } });
    const unverified = identityFromDecoded({ uid: 'u2', email: 'c@d.org' });
    // Assert
    assert.deepEqual(identity, { uid: 'u1', email: 'a@b.org', name: '', picture: '', emailVerified: true, signInProvider: 'google.com', secondFactor: '', exp: 123 });
    assert.equal(unverified.emailVerified, false);
  });

  test('an unverified sign-in with a provisioned email is refused and does not bind the uid', async () => {
    // Arrange
    const attacker = firebaseIdentity({ uid: 'attacker-uid', email: P1, emailVerified: false });
    // Act
    const err = await rejection(resolveUser(attacker));
    // Assert
    assert.equal(err.status, 403);
    assert.equal(err.message, AUTH_MESSAGES.VERIFY_EMAIL);
    const parent = await app.models.User.findOne({ email: P1 }).lean();
    assert.equal(parent.firebaseUid, undefined);
  });

  test('a verified sign-in binds the uid, and a different uid for that email is then refused', async () => {
    // Arrange
    const owner = firebaseIdentity({ uid: 'real-p1-uid', email: P1, emailVerified: true });
    const other = firebaseIdentity({ uid: 'second-uid', email: P1, emailVerified: true });
    // Act
    const user = await resolveUser(owner);
    const err = await rejection(resolveUser(other));
    // Assert
    assert.equal(String(user._id), ids[P1]);
    assert.equal((await app.models.User.findById(ids[P1]).lean()).firebaseUid, 'real-p1-uid');
    assert.equal(err.status, 403);
    assert.equal(err.message, AUTH_MESSAGES.LINKED_ELSEWHERE);
  });

  test('an already-bound uid keeps working even if the token email is unverified', async () => {
    // Arrange
    const owner = firebaseIdentity({ uid: 'real-p1-uid', email: P1, emailVerified: false });
    // Act
    const user = await resolveUser(owner);
    // Assert
    assert.equal(String(user._id), ids[P1]);
  });

  test('an unverified sign-in never auto-provisions an account', async () => {
    // Arrange
    env.allowSelfSignup = true;
    const stranger = firebaseIdentity({ uid: 'stranger-uid', email: 'stranger@else.org', emailVerified: false });
    try {
      // Act
      const err = await rejection(resolveUser(stranger));
      // Assert
      assert.equal(err.status, 403);
      assert.equal(err.message, AUTH_MESSAGES.VERIFY_EMAIL);
      assert.equal(await app.models.User.countDocuments({ email: 'stranger@else.org' }), 0);
    } finally {
      env.allowSelfSignup = false;
    }
  });
});

describe('H-1: DEMO_MODE fails closed', () => {
  test('DEMO_MODE defaults to false when unset', async () => {
    // Arrange
    const { spawnSync } = await import('node:child_process');
    const os = await import('node:os');
    const envUrl = new URL('../src/config/env.js', import.meta.url).href;
    // Act (cwd without a .env file, and no DEMO_MODE in the environment)
    const out = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(envUrl)}).then((m) => process.stdout.write(String(m.env.demoMode)))`], {
      cwd: os.tmpdir(), env: { PATH: process.env.PATH }, encoding: 'utf8',
    });
    // Assert
    assert.equal(out.stdout, 'false');
  });

  test('production with DEMO_MODE=true refuses to boot', async () => {
    // Arrange
    const { enforceBootConfig } = await import('../src/config/guards.js');
    const exits = [];
    const log = { warn: () => {}, error: () => {} };
    const cfg = { nodeEnv: 'production', demoMode: true, fieldEncryptionKey: 'ab'.repeat(32), selfSignupRole: 'parent' };
    // Act
    const ok = enforceBootConfig(cfg, { exit: (code) => exits.push(code), log });
    // Assert
    assert.equal(ok, false);
    assert.deepEqual(exits, [1]);
  });

  test('/api/health no longer reveals demoMode', async () => {
    // Act
    const res = await app.call('GET', '/health');
    // Assert
    assert.equal(res.status, 200);
    assert.equal('demoMode' in res.body, false);
  });
});

describe('M-4: FIELD_ENCRYPTION_KEY is required in production', () => {
  test('production refuses a missing, malformed or placeholder key; development only warns', async () => {
    // Arrange
    const { bootConfigProblems } = await import('../src/config/guards.js');
    const prod = (key) => bootConfigProblems({ nodeEnv: 'production', demoMode: false, fieldEncryptionKey: key });
    // Act
    const missing = prod('');
    const malformed = prod('zz'.repeat(32));
    const placeholder = prod('0'.repeat(64));
    const good = prod('ab'.repeat(32));
    const dev = bootConfigProblems({ nodeEnv: 'development', demoMode: true, fieldEncryptionKey: '' });
    // Assert
    for (const r of [missing, malformed, placeholder]) assert.equal(r.errors.length, 1);
    assert.deepEqual(good, { errors: [], warnings: [] });
    assert.equal(dev.errors.length, 0);
    assert.equal(dev.warnings.length, 1);
  });
});

describe('H-2: self-signup creates a pending parent', () => {
  const NEWBIE = 'newbie@test.org';
  const ROGUE = 'rogue@else.org';

  afterEach(() => {
    env.allowSelfSignup = false;
    env.selfSignupRole = 'parent';
  });

  test('a new sign-in becomes an inactive, pending parent even if SELF_SIGNUP_ROLE asks for more', async () => {
    // Arrange (newbie's email matches the school domain: still pending)
    env.allowSelfSignup = true;
    env.selfSignupRole = 'admin';
    // Act
    const me = await app.as(NEWBIE).get('/auth/me');
    await app.drain();
    // Assert
    assert.equal(me.status, 200);
    assert.equal(me.body.user.pendingApproval, true);
    const doc = await app.models.User.findOne({ email: NEWBIE }).lean();
    assert.equal(doc.role, 'parent');
    assert.equal(doc.isActive, false);
    const note = await app.models.Notification.findOne({ recipient: ids[ADMIN], type: 'account' }).lean();
    assert.ok(note, 'admins are notified in-app');
  });

  test('a pending account is refused everywhere except GET /api/auth/me', async () => {
    // Act
    const res = await app.as(NEWBIE).get('/messages/conversations');
    // Assert
    assert.equal(res.status, 403);
    assert.equal(res.body.pending, true);
    assert.equal(res.body.error, 'Your account is waiting for approval by your school administrator.');
  });

  test('admins list pending accounts separately from everyone else', async () => {
    // Act
    const pending = await app.as(ADMIN).get('/admin/users?pending=true');
    const all = await app.as(ADMIN).get('/admin/users');
    const bad = await app.as(ADMIN).get('/admin/users?pending=maybe');
    // Assert
    assert.deepEqual(pending.body.users.map((u) => u.email), [NEWBIE]);
    assert.ok(!all.body.users.some((u) => u.email === NEWBIE));
    assert.equal(bad.status, 400);
  });

  test('approval cannot grant admin; approving as teacher activates the account', async () => {
    // Arrange
    const id = String((await app.models.User.findOne({ email: NEWBIE }).lean())._id);
    // Act
    const asAdmin = await app.as(ADMIN).post(`/admin/users/${id}/approve`, { role: 'admin' });
    const byNonAdmin = await app.as(P1).post(`/admin/users/${id}/approve`, { role: 'teacher' });
    const ok = await app.as(ADMIN).post(`/admin/users/${id}/approve`, { role: 'teacher' });
    const again = await app.as(ADMIN).post(`/admin/users/${id}/approve`, { role: 'teacher' });
    // Assert
    assert.equal(asAdmin.status, 400);
    assert.equal(byNonAdmin.status, 403);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.role, 'teacher');
    assert.equal(ok.body.user.pendingApproval, false);
    assert.equal(again.status, 404);
    assert.equal((await app.as(NEWBIE).get('/messages/conversations')).status, 200);
  });

  test('rejecting (deactivating) a pending account ends the waiting state', async () => {
    // Arrange
    env.allowSelfSignup = true;
    await app.as(ROGUE).get('/auth/me');
    const id = String((await app.models.User.findOne({ email: ROGUE }).lean())._id);
    // Act
    const del = await app.as(ADMIN).del(`/admin/users/${id}`);
    const me = await app.as(ROGUE).get('/auth/me');
    // Assert
    assert.equal(del.status, 200);
    assert.equal(me.status, 403);
    assert.match(me.body.error, /deactivated/);
  });
});

describe('M-8: profile spoofing', () => {
  test('displayName is trimmed, control/bidi characters stripped, and limited to 60 characters', async () => {
    // Act
    const ok = await app.as(P1).patch('/auth/me', { displayName: '  ‮Pat\u0000 Parent\u0007  ' });
    const long = await app.as(P1).patch('/auth/me', { displayName: 'x'.repeat(61) });
    const blank = await app.as(P1).patch('/auth/me', { displayName: '\u0000 ' });
    // Assert
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.displayName, 'Pat Parent');
    assert.equal(long.status, 400);
    assert.equal(blank.status, 400);
  });

  test('photoURL must be https, at most 500 characters, and on an allowed photo host', async () => {
    // Act
    const http = await app.as(P1).patch('/auth/me', { photoURL: 'http://lh3.googleusercontent.com/a.png' });
    const js = await app.as(P1).patch('/auth/me', { photoURL: 'javascript:alert(1)' });
    const long = await app.as(P1).patch('/auth/me', { photoURL: `https://lh3.googleusercontent.com/${'a'.repeat(500)}` });
    const tracker = await app.as(P1).patch('/auth/me', { photoURL: 'https://evil.example/pixel.png' });
    const ok = await app.as(P1).patch('/auth/me', { photoURL: 'https://lh3.googleusercontent.com/a/photo.png' });
    // Assert
    assert.equal(http.status, 400);
    assert.equal(js.status, 400);
    assert.equal(long.status, 400);
    assert.equal(tracker.status, 400);
    assert.equal(ok.body.user.photoURL, 'https://lh3.googleusercontent.com/a/photo.png');
  });

  test('a disallowed photoURL already stored is stripped on read', async () => {
    // Arrange
    await app.models.User.collection.updateOne({ email: P1 }, { $set: { photoURL: 'https://evil.example/pixel.png' } });
    // Act
    const me = await app.as(P1).get('/auth/me');
    const recipients = await app.as(T1).get('/messages/recipients?q=Pat');
    // Assert
    assert.equal(me.body.user.photoURL, '');
    assert.ok(recipients.body.recipients.every((r) => r.photoURL === ''));
  });

  test('students cannot change their own name or photo', async () => {
    // Act
    const name = await app.as(S1).patch('/auth/me', { displayName: 'Principal Smith' });
    const photo = await app.as(S1).patch('/auth/me', { photoURL: 'https://lh3.googleusercontent.com/a.png' });
    // Assert
    assert.equal(name.status, 403);
    assert.equal(photo.status, 403);
    assert.equal((await app.models.User.findById(ids[S1]).lean()).displayName, 'Ava Student');
  });
});
