import { bootApp, onboard, NO_LIMITS, ADMIN, T1, S1, S2, P1 } from './helpers/harness.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

let app;
let ids;

before(async () => {
  app = await bootApp();
  ({ ids } = await onboard(app));
});
after(async () => { await app?.close(); });

const head = async (path, init = {}) => fetch(`${app.base}${path}`, init);
const directives = (csp) => Object.fromEntries(csp.split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
  const [name, ...values] = d.split(/\s+/);
  return [name, values];
}));

describe('SS-W01/L6: enforced Content-Security-Policy', () => {
  test('the app gets a strict CSP that allows Firebase but no inline script', async () => {
    // Act
    const res = await head('/app/');
    const csp = directives(res.headers.get('content-security-policy'));
    // Assert
    assert.deepEqual(csp['script-src'], ["'self'", 'https://www.gstatic.com/firebasejs/10.12.5/', 'https://apis.google.com']);
    assert.ok(!csp['script-src'].includes("'unsafe-inline'"));
    assert.deepEqual(csp['style-src-attr'], ["'unsafe-inline'"]);
    assert.ok(!csp['style-src'].includes("'unsafe-inline'"));
    assert.deepEqual(csp['frame-ancestors'], ["'none'"]);
    assert.deepEqual(csp['object-src'], ["'none'"]);
    assert.ok(csp['frame-src'].includes('https://saphron-sua.firebaseapp.com'));
    assert.ok(csp['img-src'].includes('https://lh3.googleusercontent.com'));
    assert.deepEqual(csp['report-uri'], ['/api/csp-report']);
    assert.equal(res.headers.get('content-security-policy-report-only'), null, 'enforced, not report-only');
  });

  test('the landing page CSP has no Firebase, no frames and connect-src self', async () => {
    // Act
    const csp = directives((await head('/')).headers.get('content-security-policy'));
    // Assert
    assert.deepEqual(csp['script-src'], ["'self'"]);
    assert.deepEqual(csp['connect-src'], ["'self'"]);
    assert.deepEqual(csp['frame-src'], ["'none'"]);
  });

  test('companion headers: COOP, CORP, Referrer-Policy, Permissions-Policy, X-Frame-Options, robots', async () => {
    // Act
    const res = await head('/api/health');
    // Assert
    assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-site');
    assert.equal(res.headers.get('cross-origin-embedder-policy'), null);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.match(res.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
  });
});

describe('SS-W04: API responses are never cached', () => {
  test('success, 404 and error responses carry no-store and no ETag', async () => {
    // Act
    const ok = await app.as(S1).get('/settings');
    const missing = await app.as(S1).get('/nope');
    const bad = await app.as(S1).get('/messages/conversations/not-an-id');
    // Assert
    for (const r of [ok, missing, bad]) {
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.equal(r.headers.get('pragma'), 'no-cache');
      assert.equal(r.headers.get('etag'), null);
    }
  });
});

describe('SS-W03: CORS never sends credentials', () => {
  test('a cross-origin request gets no Access-Control-Allow-Credentials', async () => {
    // Act
    const res = await head('/api/auth/config', { headers: { Origin: 'https://evil.example' } });
    // Assert
    assert.equal(res.headers.get('access-control-allow-credentials'), null);
  });

  test('production CORS refuses "*", localhost and http origins', async () => {
    // Arrange
    const { clientOriginProblem } = await import('../src/config/guards.js');
    // Act / Assert
    assert.match(clientOriginProblem('*'), /not allowed/);
    assert.match(clientOriginProblem('http://localhost:5173'), /localhost/);
    assert.match(clientOriginProblem('http://app.example.org'), /https/);
    assert.equal(clientOriginProblem('https://app.example.org,https://sua.saphron.org'), null);
  });
});

describe('C-RL-1: request body limits', () => {
  test('a 200 KB JSON body on a normal route gets 413', async () => {
    // Act
    const res = await app.as(S1).post(`/messages/conversations`, { recipientId: ids[S2], body: 'x'.repeat(200 * 1024) });
    // Assert
    assert.equal(res.status, 413);
  });

  test('roster import still accepts a large (~500 KB) body', async () => {
    // Arrange
    const people = Array.from({ length: 4000 }, (_, i) => ({ email: `bulk${i}@test.org`, name: `Bulk Person ${i} ${'x'.repeat(80)}`, role: 'parent' }));
    // Act
    const res = await app.as(ADMIN).post('/admin/roster/import', { people });
    // Assert
    assert.equal(res.status, 200);
    assert.equal(res.body.summary.created, 4000);
  });
});

describe('SS-W01: CSP violation reports', () => {
  test('a report is accepted with 204 and logs only directive + blocked origin', async () => {
    // Arrange
    const logged = [];
    const original = console.warn;
    console.warn = (...args) => logged.push(args.join(' '));
    // Act
    const res = await head('/api/csp-report', {
      method: 'POST', headers: { 'Content-Type': 'application/csp-report' },
      body: JSON.stringify({ 'csp-report': { 'effective-directive': 'script-src-elem', 'blocked-uri': 'https://evil.example/x.js?user=ava', 'document-uri': 'https://app/app/#/messages/123' } }),
    });
    console.warn = original;
    // Assert
    assert.equal(res.status, 204);
    const line = logged.find((l) => l.startsWith('[csp]'));
    assert.equal(line, '[csp] blocked script-src-elem https://evil.example');
  });

  test('a report over 8 KB is refused', async () => {
    // Act
    const res = await head('/api/csp-report', { method: 'POST', headers: { 'Content-Type': 'application/csp-report' }, body: JSON.stringify({ 'csp-report': { x: 'y'.repeat(9000) } }) });
    // Assert
    assert.equal(res.status, 413);
  });
});

describe('M10/OPS-06: rate limits', () => {
  test('the per-user limit blocks one user but not another user behind the same IP', async () => {
    // Arrange
    const { setLimits } = await import('../src/http/rateLimits.js');
    setLimits({ ...NO_LIMITS, user: 3 });
    // Act
    const a = [];
    for (let i = 0; i < 4; i += 1) a.push((await app.as(P1).get('/settings')).status);
    const other = await app.as(T1).get('/settings');
    // Assert
    assert.deepEqual(a, [200, 200, 200, 429]);
    assert.equal(other.status, 200);
    setLimits(NO_LIMITS);
  });

  test('failed /api/auth calls from one IP are limited while successful ones are not counted', async () => {
    // Arrange
    const { setLimits } = await import('../src/http/rateLimits.js');
    setLimits({ ...NO_LIMITS, authFailures: 2 });
    // Act
    const good = [];
    for (let i = 0; i < 3; i += 1) good.push((await app.as(S1).get('/auth/me')).status);
    const bad = [];
    for (let i = 0; i < 3; i += 1) bad.push((await app.call('GET', '/auth/me', { headers: { Authorization: 'Bearer nope' } })).status);
    // Assert
    assert.deepEqual(good, [200, 200, 200]);
    assert.deepEqual(bad, [401, 401, 429]);
    setLimits(NO_LIMITS);
  });

  test('the global per-IP limit runs before body parsing', async () => {
    // Arrange
    const { setLimits } = await import('../src/http/rateLimits.js');
    setLimits({ ...NO_LIMITS, ip: 1 });
    await app.call('GET', '/auth/config');
    // Act: a malformed body would be a 400 if it were parsed first
    const res = await head('/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{not json' });
    // Assert
    assert.equal(res.status, 429);
    setLimits(NO_LIMITS);
  });

  test('sending messages is limited per user per minute', async () => {
    // Arrange
    const { setLimits } = await import('../src/http/rateLimits.js');
    setLimits({ ...NO_LIMITS, sendMessage: 2 });
    const convo = (await app.as(S2).post('/messages/conversations', { recipientId: ids[S1] })).body.conversationId;
    // Act
    const statuses = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await app.as(S2).post(`/messages/conversations/${convo}/messages`, { body: `hi ${i}` })).status);
    // Assert
    assert.deepEqual(statuses, [201, 201, 429]);
    setLimits(NO_LIMITS);
  });

  test('students must type two characters to search the directory', async () => {
    // Act
    const one = await app.as(S1).get('/messages/recipients?q=a');
    const two = await app.as(S1).get('/messages/recipients?q=Be');
    // Assert
    assert.equal(one.status, 400);
    assert.equal(two.status, 200);
  });
});
