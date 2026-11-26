import { bootApp, onboard, ADMIN, S1, S2, P1, P2 } from './helpers/harness.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';

const EVENT_TIMEOUT_MS = 3000;
const QUIET_MS = 300;

let app;
let ids;
let bus;
const sockets = [];

function socketFor(email) {
  const socket = connect(app.base, { path: '/socket.io', auth: { token: `demo:${email}` }, transports: ['websocket'], forceNew: true, reconnection: false });
  sockets.push(socket);
  return socket;
}

function open(email) {
  const socket = socketFor(email);
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

const next = (socket, event) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), EVENT_TIMEOUT_MS);
  socket.once(event, (payload) => { clearTimeout(timer); resolve(payload); });
});

const nothing = (socket, event) => new Promise((resolve, reject) => {
  const handler = () => reject(new Error(`unexpected ${event}`));
  socket.once(event, handler);
  setTimeout(() => { socket.off(event, handler); resolve(); }, QUIET_MS);
});

async function addStudent(email, name) {
  const res = await app.as(ADMIN).post('/admin/users', { email, displayName: name, role: 'student' });
  assert.equal(res.status, 201);
  return res.body.user._id;
}

before(async () => {
  app = await bootApp({ sockets: true });
  ({ ids } = await onboard(app));
  bus = await import('../src/realtime/bus.js');
});
after(async () => {
  sockets.forEach((s) => s.disconnect());
  await app?.close();
});

describe('H-3: sockets follow account changes', () => {
  test('deactivating a user disconnects their live sockets and blocks reconnects', async () => {
    // Arrange
    const id = await addStudent('gone@test.org', 'Gone Student');
    const socket = await open('gone@test.org');
    const dropped = next(socket, 'disconnect');
    // Act
    await app.as(ADMIN).del(`/admin/users/${id}`);
    // Assert
    assert.equal(await dropped, 'io server disconnect');
    await assert.rejects(open('gone@test.org'), /deactivated/);
  });

  test('a role change disconnects the user so the socket re-authenticates', async () => {
    // Arrange
    const id = await addStudent('promoted@test.org', 'Promoted Student');
    const socket = await open('promoted@test.org');
    const dropped = next(socket, 'disconnect');
    // Act
    await app.as(ADMIN).patch(`/admin/users/${id}`, { role: 'teacher' });
    // Assert
    assert.equal(await dropped, 'io server disconnect');
  });

  test('linking guardians disconnects both the student and the parents', async () => {
    // Arrange
    const id = await addStudent('linked@test.org', 'Linked Student');
    const [student, parent] = await Promise.all([open('linked@test.org'), open(P2)]);
    const drops = Promise.all([next(student, 'disconnect'), next(parent, 'disconnect')]);
    // Act
    await app.as(ADMIN).post(`/admin/users/${id}/guardians`, { guardianIds: [ids[P2]], reason: 'Custody papers verified' });
    // Assert
    assert.deepEqual(await drops, ['io server disconnect', 'io server disconnect']);
  });

  test('an event after the token expired emits auth:expired and disconnects', async () => {
    // Arrange
    const socket = await open(S2);
    const [server] = await bus.getIo().in(bus.userRoom(ids[S2])).fetchSockets();
    server.data.tokenExpMs = Date.now() - 1;
    const expired = next(socket, 'auth:expired');
    const dropped = next(socket, 'disconnect');
    // Act
    socket.emit('read', { conversationId: '0'.repeat(24) });
    // Assert
    await expired;
    assert.equal(await dropped, 'io server disconnect');
  });

  test('events beyond 20 per 5 seconds are dropped', async () => {
    // Arrange
    const socket = await open(S1);
    const ATTEMPTS = 30;
    // Act
    const results = await Promise.allSettled(Array.from({ length: ATTEMPTS }, () => socket.timeout(1000).emitWithAck('presence:query', { userIds: [] })));
    // Assert
    const answered = results.filter((r) => r.status === 'fulfilled').length;
    assert.ok(answered >= 20 && answered <= 21, `answered ${answered}`);
    socket.disconnect();
  });

  test('a user may hold at most 10 connections', async () => {
    // Arrange
    const held = [];
    for (let i = 0; i < 10; i += 1) held.push(await open('t2@test.org'));
    // Act
    const extra = open('t2@test.org');
    // Assert
    await assert.rejects(extra, /Too many/);
    held.forEach((s) => s.disconnect());
  });

  test('a packet over 16 KB closes the connection', async () => {
    // Arrange
    const socket = await open(P1);
    const dropped = next(socket, 'disconnect');
    // Act
    socket.emit('typing', { conversationId: '0'.repeat(24), junk: 'x'.repeat(20 * 1024) });
    // Assert
    assert.notEqual(await dropped, 'io client disconnect');
  });

  test('malformed payloads are ignored', async () => {
    // Arrange
    const [s1, s2] = await Promise.all([open(S1), open(S2)]);
    const start = await app.as(S1).post('/messages/conversations', { recipientId: ids[S2] });
    const quiet = nothing(s2, 'typing');
    // Act
    s1.emit('typing', { conversationId: start.body.conversationId, isTyping: 'yes' });
    const tooMany = await s1.emitWithAck('presence:query', { userIds: Array.from({ length: 101 }, () => ids[S2]) });
    // Assert
    await quiet;
    assert.deepEqual(tooMany, {});
  });
});

describe('M-1: presence is limited to contacts', () => {
  test('presence:query reports false for online users who are not contacts', async () => {
    // Arrange (S1 and S2 share a DM; S1 has no conversation with P1)
    const [s1] = await Promise.all([open(S1), open(S2), open(P1)]);
    // Act
    const ack = await s1.emitWithAck('presence:query', { userIds: [ids[S2], ids[P1]] });
    // Assert
    assert.deepEqual(ack, { [ids[S2]]: true, [ids[P1]]: false });
  });
});

describe('socket guard helpers', () => {
  test('token bucket refills over the window', async () => {
    // Arrange
    const { createTokenBucket } = await import('../src/realtime/guard.js');
    let now = 0;
    const bucket = createTokenBucket({ capacity: 2, windowMs: 1000, now: () => now });
    // Act
    const first = [bucket.take(), bucket.take(), bucket.take()];
    now = 500;
    const afterHalf = bucket.take();
    // Assert
    assert.deepEqual(first, [true, true, false]);
    assert.equal(afterHalf, true);
  });

  test('isTokenExpired treats a missing expiry (demo) as never expiring', async () => {
    // Arrange
    const { isTokenExpired } = await import('../src/realtime/guard.js');
    // Act / Assert
    assert.equal(isTokenExpired(undefined, 10), false);
    assert.equal(isTokenExpired(5, 10), true);
    assert.equal(isTokenExpired(50, 10), false);
  });
});

describe('M7: parent "messages off" also stops the live socket push', () => {
  test('a child with messages disabled receives no message:new from a group they are in', async () => {
    // Arrange: group with S1 and S2, then S1's parent turns messages off
    const group = await app.as(S2).post('/messages/groups', { name: 'Reading buddies', memberIds: [ids[S1]] });
    assert.equal(group.status, 201);
    await app.as(P1).put(`/family/children/${ids[S1]}/controls`, { locked: {}, disabled: ['messages'] });
    const socket = await open(S1);
    const quiet = nothing(socket, 'message:new');
    // Act
    await app.as(S2).post(`/messages/conversations/${group.body.conversation._id}/messages`, { body: 'SOCKET-LEAK-BODY' });
    // Assert
    await quiet;
    await app.as(P1).put(`/family/children/${ids[S1]}/controls`, { locked: {}, disabled: [] });
  });
});

describe('C-RL-3: Socket.IO handshakes are throttled per IP', () => {
  test('clientIpFrom follows the trusted proxy hop count like Express', async () => {
    // Arrange
    const { clientIpFrom } = await import('../src/http/rateLimits.js');
    // Act / Assert
    assert.equal(clientIpFrom('10.0.0.1', '203.0.113.7', 1), '203.0.113.7');
    assert.equal(clientIpFrom('10.0.0.1', '198.51.100.9, 203.0.113.7', 1), '203.0.113.7', 'a spoofed left-most entry is ignored');
    assert.equal(clientIpFrom('10.0.0.1', '', 1), '10.0.0.1');
    assert.equal(clientIpFrom('10.0.0.1', '203.0.113.7', 0), '10.0.0.1');
  });

  test('the handshake over the per-IP limit is refused before token verification', async () => {
    // Arrange
    const { setLimits, resetHandshakes } = await import('../src/http/rateLimits.js');
    resetHandshakes();
    setLimits({ handshakes: 2 });
    // Act
    const first = await open(S2);
    const second = await open(S2);
    const third = await open(S2).catch((err) => err);
    // Assert
    assert.ok(first.connected && second.connected);
    assert.match(String(third.message), /Too many connection attempts/);
    setLimits({ handshakes: 1_000_000 });
    resetHandshakes();
  });
});
