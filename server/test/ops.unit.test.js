import './helpers/env.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { matchesMagic, typeForName, safeFileName } from '../src/services/documents/fileTypes.js';
import { summarizeCspReport } from '../src/http/cspReport.js';
import { healthStatus } from '../src/http/health.js';
import { errorLogLine } from '../src/middleware/error.js';
import { mapLimit } from '../src/utils/concurrency.js';
import { createResendTransport, sendMail, setMailTransport } from '../src/utils/mailer.js';
import { buildSafetyEmail } from '../src/services/safetyEmail.js';
import { adultConcerns } from '../src/services/adultSafety.js';
import { safetyNotification } from '../src/services/safetyService.js';
import { withImportLock } from '../src/services/onboarding/index.js';
import { freshWipeProblem, seedOwner, OVERRIDE_FLAG } from '../src/seed/guard.js';

async function captureConsole(method, fn) {
  const lines = [];
  const original = console[method];
  console[method] = (...args) => lines.push(args.join(' '));
  try { await fn(); } finally { console[method] = original; }
  return lines;
}

describe('L1/SS-W12: upload type checks', () => {
  test('magic bytes must match the extension', () => {
    assert.equal(matchesMagic('a.pdf', Buffer.from('%PDF-1.7')), true);
    assert.equal(matchesMagic('a.pdf', Buffer.from('MZ\x90\x00')), false);
    assert.equal(matchesMagic('a.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
    assert.equal(matchesMagic('a.csv', Buffer.from('name,grade\nAva,3\n')), true);
    assert.equal(matchesMagic('a.docx', Buffer.from('PK\x03\x04 xl/ [Content_Types].xml')), false, 'a spreadsheet zip is not a docx');
    assert.equal(typeForName('x.html'), null);
    assert.equal(typeForName('x.svg'), null);
  });

  test('download names lose paths and header-breaking characters', () => {
    assert.equal(safeFileName('../../etc/passwd'), 'passwd');
    assert.equal(safeFileName('a"b\r\n.pdf'), 'a_b__.pdf');
  });
});

describe('OPS-12: health', () => {
  test('connected is 200; disconnected is 200 "connecting" during the boot grace, then 503', () => {
    assert.deepEqual(healthStatus('connected', 999_999), { status: 200, body: { ok: true, db: 'connected' } });
    assert.deepEqual(healthStatus('disconnected', 10_000), { status: 200, body: { ok: true, db: 'connecting' } });
    assert.deepEqual(healthStatus('disconnected', 61_000), { status: 503, body: { ok: false, db: 'disconnected' } });
  });
});

describe('OPS-11/C-ER-1: logs carry no PII', () => {
  test('the error log line has the path without the query string and no body', () => {
    // Act
    const line = errorLogLine(Object.assign(new Error('boom'), { code: 'E1' }), { method: 'GET', originalUrl: '/api/messages/recipients?q=Ava+Student', id: 'req-1', body: { email: 'a@b.org' } });
    // Assert
    assert.equal(line, '[error] GET /api/messages/recipients id=req-1 Error code=E1: boom');
  });

  test('a failed email logs neither the subject (student names) nor the address', async () => {
    // Arrange
    setMailTransport({ sendMail: async () => { throw Object.assign(new Error('550 rejected'), { code: 'EENVELOPE' }); } });
    // Act
    const lines = await captureConsole('error', () => sendMail({ to: 'p@x.org', subject: 'Safety alert (high): message from Ava Student', text: 't' }));
    setMailTransport(null);
    // Assert
    assert.equal(lines.length, 1);
    assert.ok(!lines[0].includes('Ava') && !lines[0].includes('p@x.org'));
  });

  test('CSP reports are reduced to directive + blocked origin', () => {
    // Act
    const out = summarizeCspReport([{ type: 'csp-violation', body: { effectiveDirective: 'img-src', blockedURL: 'https://t.example/p.gif?kid=1' } }]);
    // Assert
    assert.deepEqual(out, [{ directive: 'img-src', blocked: 'https://t.example' }]);
  });
});

describe('OPS-10: bounded fan-out', () => {
  test('mapLimit never runs more than the limit at once and keeps order', async () => {
    // Arrange
    let running = 0;
    let peak = 0;
    // Act
    const out = await mapLimit([...Array(20).keys()], 5, async (i) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => { setTimeout(r, 2); });
      running -= 1;
      return i * 2;
    });
    // Assert
    assert.equal(peak, 5);
    assert.deepEqual(out, [...Array(20).keys()].map((i) => i * 2));
  });
});

describe('F17: Resend HTTPS email transport', () => {
  test('retries once on a 5xx and sends one recipient per call', async () => {
    // Arrange
    const calls = [];
    const responses = [{ ok: false, status: 503 }, { ok: true, status: 200 }];
    const t = createResendTransport({ apiKey: 're_test', retryDelayMs: 0, fetchImpl: async (url, init) => { calls.push({ url, init }); return responses.shift(); } });
    // Act
    await t.sendMail({ from: 'a@x.org', to: 'p@x.org', subject: 's', text: 't' });
    // Assert
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://api.resend.com/emails');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer re_test');
    assert.deepEqual(JSON.parse(calls[0].init.body).to, ['p@x.org']);
  });

  test('a 4xx fails without retry and the error carries only the status', async () => {
    // Arrange
    let n = 0;
    const t = createResendTransport({ apiKey: 'k', retryDelayMs: 0, fetchImpl: async () => { n += 1; return { ok: false, status: 422 }; } });
    // Act / Assert
    await assert.rejects(() => t.sendMail({ to: 'p@x.org', subject: 'secret subject' }), (err) => err.code === 422 && !err.message.includes('secret'));
    assert.equal(n, 1);
  });
});

describe('C-DP-2: SAFETY_EMAIL_DETAIL', () => {
  const alert = { _id: 'a1', severity: 'high', categories: [{ id: 'violence', label: 'Violence', severity: 'high' }], summary: 'Violence (high)' };
  const student = { _id: 's1', displayName: 'Ava Student' };
  const context = [{ sender: { _id: 's1', displayName: 'Ava Student' }, body: 'CONTEXT-TOKEN', createdAt: new Date() }];

  test('summary mode sends category/severity and a link but no message text', () => {
    // Act
    const mail = buildSafetyEmail({ alert, student, flagged: 'FLAGGED-TOKEN', context, audience: 'staff', detail: 'summary' });
    // Assert
    assert.ok(!mail.text.includes('FLAGGED-TOKEN') && !mail.html.includes('FLAGGED-TOKEN'));
    assert.ok(!mail.text.includes('CONTEXT-TOKEN') && !mail.html.includes('CONTEXT-TOKEN'));
    assert.match(mail.text, /Severity: high/);
    assert.match(mail.text, /\/app\/#\/safety\/a1/);
  });

  test('full mode (the default) keeps the flagged message and context', () => {
    // Act
    const mail = buildSafetyEmail({ alert, student, flagged: 'FLAGGED-TOKEN', context, audience: 'staff', detail: 'full' });
    // Assert
    assert.ok(mail.text.includes('FLAGGED-TOKEN') && mail.text.includes('CONTEXT-TOKEN'));
  });

  test('stored/pushed safety notifications are generic', () => {
    // Act
    const n = safetyNotification({ _id: 'a1', severity: 'high' });
    // Assert
    assert.equal(n.title, 'Safety alert (high)');
    assert.equal(n.body, 'Open Saphron Sua to review.');
  });
});

describe('C-BL-1: adult message categories', () => {
  test('only child-protection categories at medium+ count for adult senders', () => {
    // Arrange
    const result = (cats) => ({ flagged: true, severity: 'high', categories: cats });
    // Act / Assert
    assert.equal(adultConcerns(result([{ id: 'profanity', severity: 'high' }])), null);
    assert.equal(adultConcerns(result([{ id: 'grooming', severity: 'low' }])), null);
    const g = adultConcerns(result([{ id: 'grooming', severity: 'high' }, { id: 'profanity', severity: 'medium' }]));
    assert.deepEqual(g.categories.map((c) => c.id), ['grooming']);
    assert.equal(g.escalate, true);
  });
});

describe('OPS-09: one roster import at a time', () => {
  test('a second concurrent import for the same school gets 409', async () => {
    // Arrange
    let release;
    const first = withImportLock('school-1', () => new Promise((r) => { release = r; }));
    // Act
    const second = withImportLock('school-1', async () => 'ran');
    // Assert
    await assert.rejects(second, (err) => err.status === 409);
    release('done');
    assert.equal(await first, 'done');
    assert.equal(await withImportLock('school-1', async () => 'again'), 'again');
  });
});

describe('C-OP-1: seed safety', () => {
  test('--fresh refuses production and non-local databases unless the override flag is given', () => {
    // Act / Assert
    assert.match(freshWipeProblem({ nodeEnv: 'production', uri: 'mongodb://localhost/x', argv: ['--fresh'] }), /production/);
    assert.match(freshWipeProblem({ nodeEnv: 'development', uri: 'mongodb+srv://u:p@cluster0.abc.mongodb.net/db', argv: ['--fresh'] }), /non-local/);
    assert.equal(freshWipeProblem({ nodeEnv: 'development', uri: 'mongodb://127.0.0.1:27017/x', argv: ['--fresh'] }), null);
    assert.equal(freshWipeProblem({ nodeEnv: 'production', uri: 'mongodb+srv://h/x', argv: ['--fresh', OVERRIDE_FLAG] }), null);
  });

  test('the seed owner comes from BOOTSTRAP_ADMIN_EMAILS, never a literal', () => {
    assert.deepEqual(seedOwner(['owner@school.org'], ''), { email: 'owner@school.org', displayName: 'owner' });
    assert.equal(seedOwner([], 'x'), null);
  });
});
