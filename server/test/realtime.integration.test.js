import { bootApp, onboard, T1, S1, S2, P2 } from './helpers/harness.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';

const EVENT_TIMEOUT_MS = 3000;
const QUIET_MS = 300;

let app;
let ids;
const sockets = [];

function open(email) {
  const socket = connect(app.base, { path: '/socket.io', auth: { token: `demo:${email}` }, transports: ['websocket'], forceNew: true, reconnection: false });
  sockets.push(socket);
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

before(async () => {
  app = await bootApp({ sockets: true });
  ({ ids } = await onboard(app));
});
after(async () => {
  sockets.forEach((s) => s.disconnect());
  await app?.close();
});

describe('socket.io realtime', () => {
  let s1;
  let s2;
  let cid;

  before(async () => {
    [s1, s2] = await Promise.all([open(S1), open(S2)]);
    const start = await app.as(S1).post('/messages/conversations', { recipientId: ids[S2] });
    cid = start.body.conversationId;
  });

  test('rejects connections without a valid token', async () => {
    const bad = connect(app.base, { path: '/socket.io', auth: { token: 'nope' }, transports: ['websocket'], forceNew: true, reconnection: false });
    sockets.push(bad);
    const err = await next(bad, 'connect_error');
    assert.match(err.message, /token|Firebase/i);
  });

  test('recipient receives message:new', async () => {
    const incoming = next(s2, 'message:new');
    await app.as(S1).post(`/messages/conversations/${cid}/messages`, { body: 'hello over sockets', clientId: 'rt-1' });
    const evt = await incoming;
    assert.equal(evt.conversationId, cid);
    assert.equal(evt.message.body, 'hello over sockets');
    assert.equal(evt.message.clientId, 'rt-1');
    assert.equal(evt.conversation.lastMessagePreview, 'hello over sockets');
  });

  test('recipient receives notification:new with delivery flags', async () => {
    const note = next(s2, 'notification:new');
    await app.as(S1).post(`/messages/conversations/${cid}/messages`, { body: 'ping' });
    const evt = await note;
    assert.equal(evt.notification.type, 'message');
    assert.deepEqual(Object.keys(evt.delivery).sort(), ['banner', 'desktop', 'preview', 'sound']);
  });

  test('typing is relayed to other participants only', async () => {
    const typing = next(s2, 'typing');
    const selfQuiet = nothing(s1, 'typing');
    s1.emit('typing', { conversationId: cid, isTyping: true });
    const evt = await typing;
    assert.deepEqual(evt, { conversationId: cid, user: { _id: ids[S1], displayName: 'Ava Student' }, isTyping: true });
    await selfQuiet;
  });

  test('non-members cannot spoof typing into a conversation', async () => {
    const p2 = await open(P2);
    const quiet = nothing(s2, 'typing');
    p2.emit('typing', { conversationId: cid, isTyping: true });
    await quiet;
  });

  test('read receipts are emitted to the sender', async () => {
    const read = next(s1, 'read');
    s2.emit('read', { conversationId: cid });
    const evt = await read;
    assert.equal(evt.userId, ids[S2]);
    assert.equal(evt.conversationId, cid);
  });

  test('presence:query reports online users, hiding those with showOnline off', async () => {
    const ack = await s1.emitWithAck('presence:query', { userIds: [ids[S2], ids[T1]] });
    assert.deepEqual(ack, { [ids[S2]]: true, [ids[T1]]: false });
    await app.as(S2).patch('/settings', { 'privacy.showOnline': false });
    const hidden = await s1.emitWithAck('presence:query', { userIds: [ids[S2]] });
    assert.deepEqual(hidden, { [ids[S2]]: false });
  });

  test('typing indicators respect privacy.typingIndicators', async () => {
    await app.as(S1).patch('/settings', { 'privacy.typingIndicators': false });
    const fresh = await open(S1);
    const quiet = nothing(s2, 'typing');
    fresh.emit('typing', { conversationId: cid, isTyping: true });
    await quiet;
  });
});
