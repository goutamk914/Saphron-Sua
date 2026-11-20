import './env.js';
import http from 'node:http';
import { MongoMemoryServer } from 'mongodb-memory-server';

/**
 * Boot the real Express app (and optionally Socket.IO) against an in-memory MongoDB.
 * Returns { base, call, as, mails, drain, models, close }.
 */
export async function bootApp({ sockets = false } = {}) {
  const mongod = await MongoMemoryServer.create();
  const { connectDB, disconnectDB } = await import('../../src/config/db.js');
  await connectDB(mongod.getUri());
  const { createApp } = await import('../../src/app.js');
  const { setMailTransport } = await import('../../src/utils/mailer.js');
  const { drainBackgroundTasks } = await import('../../src/utils/background.js');
  const models = await import('../../src/models/index.js');
  const mails = [];
  setMailTransport({ sendMail: async (m) => { mails.push(m); return { messageId: String(mails.length) }; } });

  const server = http.createServer(createApp({ rateLimitMax: 1_000_000, logRequests: false }));
  let io = null;
  if (sockets) {
    const { initRealtime } = await import('../../src/realtime/index.js');
    io = initRealtime(server);
  }
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function call(method, path, { as, body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (as) headers.Authorization = `Bearer demo:${as}`;
    const res = await fetch(`${base}/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json;
    try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
    return { status: res.status, body: json };
  }

  const as = (email) => ({
    get: (p) => call('GET', p, { as: email }),
    post: (p, body) => call('POST', p, { as: email, body }),
    patch: (p, body) => call('PATCH', p, { as: email, body }),
    put: (p, body) => call('PUT', p, { as: email, body }),
    del: (p) => call('DELETE', p, { as: email }),
  });

  async function close() {
    if (io) await new Promise((resolve) => { io.close(() => resolve()); });
    const { resetBus } = await import('../../src/realtime/bus.js');
    resetBus();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await disconnectDB();
    await mongod.stop();
  }

  return { base, call, as, mails, drain: drainBackgroundTasks, models, close, server };
}

export const ADMIN = 'admin@test.org';
export const T1 = 't1@test.org';
export const T2 = 't2@test.org';
export const S1 = 's1@test.org';
export const S2 = 's2@test.org';
export const S3 = 's3@test.org';
export const P1 = 'p1@test.org';
export const P2 = 'p2@test.org';
export const P3 = 'p3@test.org';

export const ONBOARDING = {
  org: { name: 'Saphron Test Elementary', type: 'school', emailDomain: 'test.org', timezone: 'America/New_York', contactEmail: 'office@test.org' },
  classrooms: [{ name: 'Room 1', gradeLevel: '3', teacherEmail: T1 }],
  people: [
    { email: T1, name: 'Ms. Rivera', role: 'teacher' },
    { email: T2, name: 'Mr. Chen', role: 'teacher', classroom: 'Room 2' },
    { email: S1, name: 'Ava Student', role: 'student', grade: '3', classroom: 'Room 1', guardianEmails: [P1] },
    { email: S2, name: 'Ben Student', role: 'student', grade: '3', classroom: 'Room 1', guardianEmails: [P2] },
    { email: S3, name: 'Cara Student', role: 'student', grade: '4', classroom: 'Room 2', guardianEmails: [P3] },
    { email: P1, name: 'Pat Parent', role: 'parent' },
    { email: P2, name: 'Quinn Parent', role: 'parent' },
    { email: 'not-an-email', name: 'Broken', role: 'student' },
    { email: 'wizard@test.org', name: 'Merlin', role: 'wizard' },
  ],
};

/** First sign-in becomes admin, then run onboarding. Returns { result, ids: email -> userId }. */
export async function onboard(app) {
  const me = await app.as(ADMIN).get('/auth/me');
  if (me.body.user?.role !== 'admin') throw new Error(`expected bootstrap admin, got ${JSON.stringify(me.body)}`);
  const result = await app.as(ADMIN).post('/admin/onboarding', ONBOARDING);
  if (result.status !== 200) throw new Error(`onboarding failed: ${JSON.stringify(result.body)}`);
  const users = await app.models.User.find().lean();
  const ids = Object.fromEntries(users.map((u) => [u.email, String(u._id)]));
  return { result, ids };
}
