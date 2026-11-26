import './helpers/env.js';
import crypto from 'node:crypto';
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { env } from '../src/config/env.js';
import { encrypt, decrypt, resetKeyring, hmacHex, ipHash, storedKeyId, AAD } from '../src/utils/crypto.js';
import { parseKeyring } from '../src/config/keyring.js';
import { createTokenCache, createCachedVerifier } from '../src/services/auth/tokenCache.js';
import { classifyDbError, uriHost } from '../src/config/db.js';
import { bootConfigProblems } from '../src/config/guards.js';
import { staffSignInProblem } from '../src/middleware/auth.js';
import { isAllowedPushEndpoint } from '../src/utils/push.js';
import { safePhotoURL } from '../src/utils/profile.js';

const hexKey = () => crypto.randomBytes(32).toString('hex');
const saved = { keys: env.fieldEncryptionKeys, key: env.fieldEncryptionKey, salt: env.auditSalt };
afterEach(() => {
  Object.assign(env, { fieldEncryptionKeys: saved.keys, fieldEncryptionKey: saved.key, auditSalt: saved.salt });
  resetKeyring();
});

/** Legacy "iv:tag:ct" ciphertext as written before key versioning. */
function legacyEncrypt(plain, hex) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(hex, 'hex'), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString('base64')).join(':');
}

describe('C-CR-1: versioned field encryption with AAD', () => {
  test('new ciphertexts are v2 with the active key id and round-trip', () => {
    // Arrange
    env.fieldEncryptionKeys = `k2:${hexKey()},k1:${env.fieldEncryptionKey}`;
    resetKeyring();
    // Act
    const { value, encrypted } = encrypt('hello', AAD.MESSAGE_BODY);
    // Assert
    assert.equal(encrypted, true);
    assert.match(value, /^v2:k2:/);
    assert.equal(decrypt(value, true, AAD.MESSAGE_BODY), 'hello');
    assert.equal(storedKeyId(value, true), 'k2');
  });

  test('a ciphertext moved to another field (different AAD) fails to decrypt', () => {
    // Act
    const { value } = encrypt('meet me at recess', AAD.MESSAGE_BODY);
    // Assert
    assert.equal(decrypt(value, true, AAD.ALERT_NOTE), '[unable to decrypt]');
  });

  test('legacy iv:tag:ct rows still decrypt with FIELD_ENCRYPTION_KEY as k1 after rotation', () => {
    // Arrange
    const legacy = legacyEncrypt('old message', env.fieldEncryptionKey);
    env.fieldEncryptionKeys = `k2:${hexKey()},k1:${env.fieldEncryptionKey}`;
    resetKeyring();
    // Act / Assert
    assert.equal(decrypt(legacy, true, AAD.MESSAGE_BODY), 'old message');
  });

  test('a value written with a retired key that is no longer in the ring reports a missing key', () => {
    // Arrange
    const { value } = encrypt('x', AAD.MESSAGE_BODY);
    env.fieldEncryptionKeys = `k9:${hexKey()}`;
    resetKeyring();
    // Act / Assert
    assert.equal(decrypt(value, true, AAD.MESSAGE_BODY), '[unable to decrypt: key missing]');
  });

  test('keyring parsing rejects malformed and duplicate entries', () => {
    // Act / Assert
    assert.match(parseKeyring({ fieldEncryptionKeys: 'k1:zz' }).error, /must look like/);
    assert.match(parseKeyring({ fieldEncryptionKeys: `k1:${'ab'.repeat(32)},k1:${'cd'.repeat(32)}` }).error, /repeats/);
    assert.equal(parseKeyring({ fieldEncryptionKey: 'ab'.repeat(32) }).keys[0].id, 'k1');
  });
});

describe('L5/C-CR-3: IP hashes are keyed', () => {
  test('equal IPs hash equal under one key and differently under another', () => {
    // Act
    const a1 = hmacHex('203.0.113.7', 'key-a');
    const a2 = hmacHex('203.0.113.7', 'key-a');
    const b = hmacHex('203.0.113.7', 'key-b');
    // Assert
    assert.equal(a1, a2);
    assert.notEqual(a1, b);
  });

  test('ipHash is not the unsalted SHA-256 of the IP', () => {
    // Act
    const unsalted = crypto.createHash('sha256').update('203.0.113.7').digest('hex');
    // Assert
    assert.notEqual(ipHash('203.0.113.7'), unsalted);
    assert.match(ipHash('203.0.113.7'), /^[0-9a-f]{64}$/);
  });
});

describe('OPS-07: verified-token cache', () => {
  const identity = (exp) => ({ uid: 'u1', exp });

  test('a token is verified with the revocation check once, then served from cache', async () => {
    // Arrange
    const calls = [];
    const verify = createCachedVerifier(async (token, checkRevoked) => { calls.push(checkRevoked); return identity(Math.floor(Date.now() / 1000) + 3600); });
    // Act
    await verify('tok');
    await verify('tok');
    await verify('tok', { forceRevocationCheck: true });
    // Assert
    assert.deepEqual(calls, [true, true]);
  });

  test('entries expire at min(token exp, now + 5 minutes)', () => {
    // Arrange
    let now = 1_000_000;
    const cache = createTokenCache({ now: () => now });
    cache.set('short', identity(now / 1000 + 60));
    cache.set('long', identity(now / 1000 + 3600));
    // Act
    now += 61_000;
    const short = cache.get('short');
    const long1 = cache.get('long');
    now += 5 * 60_000;
    const long2 = cache.get('long');
    // Assert
    assert.equal(short, null);
    assert.ok(long1);
    assert.equal(long2, null);
  });

  test('the cache is a bounded LRU', () => {
    // Arrange
    const cache = createTokenCache({ max: 2 });
    const exp = Math.floor(Date.now() / 1000) + 3600;
    // Act
    cache.set('a', identity(exp));
    cache.set('b', identity(exp));
    cache.get('a');
    cache.set('c', identity(exp));
    // Assert
    assert.equal(cache.size(), 2);
    assert.ok(cache.get('a'));
    assert.equal(cache.get('b'), null);
  });
});

describe('Local run: MongoDB errors are explained without secrets', () => {
  const URI = 'mongodb+srv://sua_app:S3cretPass@saphron-sua.abcde.mongodb.net/saphron_sua?retryWrites=true';

  test('a missing cluster host is reported as such, without user or password', () => {
    // Act
    const { kind, message } = classifyDbError(Object.assign(new Error('querySrv ENOTFOUND _mongodb._tcp.saphron-sua.abcde.mongodb.net'), { code: 'ENOTFOUND' }), URI);
    // Assert
    assert.equal(kind, 'dns');
    assert.match(message, /does not exist/);
    assert.ok(!message.includes('S3cretPass') && !message.includes('sua_app'));
    assert.equal(uriHost(URI), 'saphron-sua.abcde.mongodb.net');
  });

  test('auth failures and timeouts get their own actionable lines', () => {
    // Act
    const auth = classifyDbError(new Error('bad auth : authentication failed'), URI);
    const net = classifyDbError(Object.assign(new Error('Server selection timed out after 8000 ms'), { name: 'MongoServerSelectionError' }), URI);
    // Assert
    assert.equal(auth.kind, 'auth');
    assert.match(auth.message, /username\/password/);
    assert.equal(net.kind, 'network');
    assert.match(net.message, /Network Access/);
  });
});

describe('OPS-14/C-CF-2: production boot guards', () => {
  const good = {
    nodeEnv: 'production', demoMode: false, fieldEncryptionKey: 'ab'.repeat(32), mongoUriSet: true, firebaseConfigured: true,
    clientOrigin: 'https://sua.saphron.org', clientOriginSet: true, appUrl: 'https://sua.saphron.org', mailConfigured: true, bootstrapAdminEmails: ['owner@x.org'],
  };

  test('a complete production config passes', () => {
    assert.deepEqual(bootConfigProblems(good), { errors: [], warnings: [] });
  });

  test('missing MONGODB_URI, Firebase, CORS wildcard and http APP_URL are fatal', () => {
    // Act
    const { errors } = bootConfigProblems({ ...good, mongoUriSet: false, firebaseConfigured: false, clientOrigin: '*', appUrl: 'http://x.org' });
    // Assert
    assert.equal(errors.length, 4);
  });

  test('missing email transport and bootstrap list only warn', () => {
    // Act
    const { errors, warnings } = bootConfigProblems({ ...good, mailConfigured: false, bootstrapAdminEmails: [] });
    // Assert
    assert.equal(errors.length, 0);
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /safety emails are disabled/);
  });
});

describe('C-AU-2: optional staff SSO requirement', () => {
  test('a password sign-in for a teacher is refused only when the requirement is on', () => {
    // Arrange
    const teacher = { role: 'teacher' };
    // Act / Assert
    assert.match(staffSignInProblem(teacher, { signInProvider: 'password' }, true), /Google or Microsoft/);
    assert.equal(staffSignInProblem(teacher, { signInProvider: 'google.com' }, true), null);
    assert.equal(staffSignInProblem(teacher, { signInProvider: 'password', secondFactor: 'totp' }, true), null);
    assert.equal(staffSignInProblem({ role: 'parent' }, { signInProvider: 'password' }, true), null);
    assert.equal(staffSignInProblem(teacher, { signInProvider: 'password' }, false), null);
  });
});

describe('F8 + M-08: outbound URL allowlists', () => {
  test('push endpoints must be https on a known push service', () => {
    assert.equal(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/x'), true);
    assert.equal(isAllowedPushEndpoint('https://web.push.apple.com/abc'), true);
    assert.equal(isAllowedPushEndpoint('https://db5p.notify.windows.com/w/?token=1'), true);
    assert.equal(isAllowedPushEndpoint('http://fcm.googleapis.com/x'), false);
    assert.equal(isAllowedPushEndpoint('https://evilfcm.googleapis.com.attacker.io/x'), false);
    assert.equal(isAllowedPushEndpoint('https://169.254.169.254/latest'), false);
  });

  test('photo URLs are kept only on Google/Microsoft photo hosts', () => {
    assert.equal(safePhotoURL('https://lh3.googleusercontent.com/a/b'), 'https://lh3.googleusercontent.com/a/b');
    assert.equal(safePhotoURL('https://graph.microsoft.com/v1.0/me/photo/$value'), 'https://graph.microsoft.com/v1.0/me/photo/$value');
    assert.equal(safePhotoURL('https://tracker.example/p.gif'), '');
    assert.equal(safePhotoURL('http://lh3.googleusercontent.com/a'), '');
    assert.equal(safePhotoURL('https://lh3.googleusercontent.com:8443/a'), '');
  });
});
