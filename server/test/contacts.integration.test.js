import { bootApp, onboard, NO_LIMITS, T1, P1 } from './helpers/harness.js';
import { allowGeneralSignup, signUpMember, makeContacts, contactIdFor, OWNER } from './helpers/members.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { REQUEST_REPLY, visibleTo, mayRequestAgain, DECLINE_COOLDOWN_DAYS } from '../src/services/contacts/manage.js';
import { pairKey } from '../src/services/contacts/index.js';

const A = 'alice@gmail.test';
const B = 'bob@gmail.test';
const C = 'carol@gmail.test';
const D = 'dan@gmail.test';
const E = 'erin@gmail.test';

describe('contact helpers (pure)', () => {
  test('pairKey is order independent', () => {
    assert.equal(pairKey('b'.repeat(24), 'a'.repeat(24)), pairKey('a'.repeat(24), 'b'.repeat(24)));
  });

  test('pending rows are visible only to the recipient, blocks only to the blocker, declines to nobody', () => {
    const row = { requester: 'r', recipient: 'x' };
    assert.equal(visibleTo({ ...row, status: 'pending' }, 'x'), true);
    assert.equal(visibleTo({ ...row, status: 'pending' }, 'r'), false);
    assert.equal(visibleTo({ ...row, status: 'blocked', blockedBy: 'r' }, 'x'), false);
    assert.equal(visibleTo({ ...row, status: 'declined' }, 'r'), false);
    assert.equal(visibleTo({ ...row, status: 'accepted' }, 'q'), false);
  });

  test('L2: a declined requester waits the cooldown; the person who declined may ask at once', () => {
    const now = Date.now();
    const declined = { requester: 'r', recipient: 'x', status: 'declined', respondedAt: new Date(now - 1000) };
    assert.equal(mayRequestAgain(declined, 'r', now), false);
    assert.equal(mayRequestAgain(declined, 'x', now), true);
    const old = { ...declined, respondedAt: new Date(now - (DECLINE_COOLDOWN_DAYS * 24 * 3600e3 + 1000)) };
    assert.equal(mayRequestAgain(old, 'r', now), true);
    assert.equal(mayRequestAgain({ ...declined, status: 'blocked' }, 'x', now), false);
  });
});

describe('general-account contacts', () => {
  let app;
  const ids = {};
  const dm = (from, to, body = 'hi') => app.as(from).post('/messages/conversations', { recipientId: ids[to], body });

  before(async () => {
    app = await bootApp();
    Object.assign(ids, (await onboard(app)).ids);
    await allowGeneralSignup();
    for (const email of [A, B, C, D, E, OWNER]) ids[email] = await signUpMember(app, email);
  });
  after(async () => { await app?.close(); });

  test('a request for an existing, a missing and an org email gets the identical reply', async () => {
    const existing = await app.as(A).post('/contacts/requests', { email: B });
    const missing = await app.as(A).post('/contacts/requests', { email: 'nobody.here@gmail.test' });
    const orgEmail = await app.as(A).post('/contacts/requests', { email: T1 });
    await app.drain();
    for (const res of [existing, missing, orgEmail]) {
      assert.equal(res.status, 202);
      assert.deepEqual(res.body, REQUEST_REPLY);
    }
    assert.equal(await app.models.Contact.countDocuments({ requester: ids[A] }), 1, 'only the real member got a request');
    assert.equal((await app.as(A).post('/contacts/requests', { email: 'not-an-email' })).status, 400);
  });

  test('the requester never sees the pending request; the recipient does', async () => {
    const mine = await app.as(A).get('/contacts');
    const theirs = await app.as(B).get('/contacts');
    assert.deepEqual([mine.body.contacts, mine.body.incoming, mine.body.blocked], [[], [], []]);
    assert.deepEqual(theirs.body.incoming.map((c) => c.user._id), [ids[A]]);
  });

  test('a pending contact cannot DM; after accepting, DMs work', async () => {
    assert.equal((await dm(A, B)).status, 403);
    const id = await contactIdFor(app, B, ids[A], 'incoming');
    const accepted = await app.as(B).post(`/contacts/${id}/accept`);
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.contact.user._id, ids[A]);
    await app.drain();
    assert.ok(await app.models.Notification.exists({ recipient: ids[A], title: 'Contact request accepted' }));
    const started = await dm(A, B, 'hello Bob');
    assert.equal(started.status, 201);
    const reply = await app.as(B).post(`/messages/conversations/${started.body.conversationId}/messages`, { body: 'hi Alice' });
    assert.equal(reply.status, 201);
  });

  test('a declined contact cannot DM, and asking again changes nothing', async () => {
    await app.as(C).post('/contacts/requests', { email: A });
    await app.drain();
    const id = await contactIdFor(app, A, ids[C], 'incoming');
    assert.equal((await app.as(A).post(`/contacts/${id}/decline`)).status, 200);
    assert.equal((await dm(C, A)).status, 403);
    assert.equal((await dm(A, C)).status, 403);
    const again = await app.as(C).post('/contacts/requests', { email: A });
    await app.drain();
    assert.deepEqual(again.body, REQUEST_REPLY);
    assert.equal((await app.models.Contact.findOne({ pairKey: pairKey(ids[A], ids[C]) }).lean()).status, 'declined');
    assert.equal((await app.as(A).get('/contacts')).body.incoming.length, 0);
  });

  test('crossing requests connect both people', async () => {
    await app.as(D).post('/contacts/requests', { email: A });
    await app.drain();
    await app.as(A).post('/contacts/requests', { email: D });
    await app.drain();
    assert.equal((await app.models.Contact.findOne({ pairKey: pairKey(ids[A], ids[D]) }).lean()).status, 'accepted');
  });

  test('groups need accepted contacts', async () => {
    await makeContacts(app, B, D, ids); // every pair must be contacts: A-B, A-D and B-D
    const ok = await app.as(A).post('/messages/groups', { name: 'Friends', memberIds: [ids[B], ids[D]] });
    const notContact = await app.as(A).post('/messages/groups', { name: 'Strangers', memberIds: [ids[B], ids[E]] });
    assert.equal(ok.status, 201);
    assert.equal(notContact.status, 403);
  });

  test('M1: a group cannot join two of my contacts who are not contacts of each other', async () => {
    await makeContacts(app, E, D, ids); // E-D are contacts; E-B are not
    const viaD = await app.as(D).post('/messages/groups', { name: 'Bridge', memberIds: [ids[B], ids[E]] });
    assert.equal(viaD.status, 403);
    assert.match(viaD.body.error, /contacts of each other/);
    const solo = await app.as(D).post('/messages/groups', { name: 'D and E', memberIds: [ids[E]] });
    assert.equal(solo.status, 201);
    const add = await app.as(D).patch(`/messages/groups/${solo.body.conversation._id}`, { addMemberIds: [ids[B]] });
    assert.equal(add.status, 403, 'adding a non-contact of an existing member is refused');
  });

  test('M1: a members\' group pauses when any pair stops being contacts', async () => {
    const group = await app.models.Conversation.create({
      type: 'group', name: 'Legacy mix', participants: [ids[D], ids[B], ids[E]], admins: [ids[D]], createdBy: ids[D], lastMessageAt: new Date(),
    });
    const res = await app.as(B).post(`/messages/conversations/${group._id}/messages`, { body: 'hi E' });
    assert.equal(res.status, 403);
  });

  test('blocking ends contact both ways at once, including existing DMs and shared groups', async () => {
    const convo = (await app.models.Conversation.findOne({ type: 'dm', participants: { $all: [ids[A], ids[B]] } }).lean())._id;
    const group = (await app.models.Conversation.findOne({ type: 'group', name: 'Friends' }).lean())._id;
    const id = await contactIdFor(app, B, ids[A]);
    assert.equal((await app.as(B).post(`/contacts/${id}/block`)).status, 200);
    assert.equal((await app.as(A).post(`/messages/conversations/${convo}/messages`, { body: 'still there?' })).status, 403);
    assert.equal((await app.as(B).post(`/messages/conversations/${convo}/messages`, { body: 'bye' })).status, 403);
    assert.equal((await app.as(A).post(`/messages/conversations/${group}/messages`, { body: 'group hi' })).status, 403);
    assert.equal((await dm(A, B)).status, 403);
    assert.deepEqual((await app.as(A).get('/contacts')).body.contacts.map((c) => c.user._id), [ids[D]], 'A no longer sees B');
    assert.deepEqual((await app.as(B).get('/contacts')).body.blocked.map((c) => c.user._id), [ids[A]]);
    await app.as(A).post('/contacts/requests', { email: B });
    await app.drain();
    assert.equal((await app.models.Contact.findById(id).lean()).status, 'blocked', 'a new request cannot undo a block');
    assert.equal((await app.as(A).post(`/contacts/${id}/block`)).status, 404, 'the blocked person cannot touch the row');
  });

  test('the blocker can unblock (remove), after which a new request is possible', async () => {
    const id = await contactIdFor(app, B, ids[A], 'blocked');
    assert.equal((await app.as(B).del(`/contacts/${id}`)).status, 200);
    await app.drain();
    assert.equal(await app.models.Contact.countDocuments({ pairKey: pairKey(ids[A], ids[B]) }), 0);
    assert.equal((await dm(A, B)).status, 403);
  });

  test('a report goes to the owner\'s queue and can also block', async () => {
    const id = await makeContacts(app, E, C, ids);
    const res = await app.as(C).post(`/contacts/${id}/report`, { reason: 'Sending me spam links', block: true });
    await app.drain();
    assert.equal(res.status, 201);
    const report = await app.models.AccountReport.findById(res.body.reportId).lean();
    assert.equal(String(report.reporter), ids[C]);
    assert.equal(String(report.subject), ids[E]);
    assert.equal((await app.models.Contact.findById(id).lean()).status, 'blocked');
    assert.ok(await app.models.Notification.exists({ recipient: ids[OWNER], refId: report._id }));
    assert.equal((await app.as(C).post(`/contacts/${id}/report`, { reason: 'x' })).status, 400, 'a reason is required');
    assert.ok(await app.models.AuditLog.exists({ action: 'contact.report', actor: ids[C] }));
  });

  test('L2: after the cooldown a declined requester may ask again (and is notified as a fresh request)', async () => {
    const row = await app.models.Contact.findOne({ pairKey: pairKey(ids[A], ids[C]) }).lean();
    assert.equal(row.status, 'declined');
    await app.models.Contact.collection.updateOne({ _id: row._id }, { $set: { respondedAt: new Date(Date.now() - 8 * 24 * 3600e3) } });
    const res = await app.as(C).post('/contacts/requests', { email: A });
    await app.drain();
    assert.deepEqual(res.body, REQUEST_REPLY);
    assert.equal((await app.models.Contact.findById(row._id).lean()).status, 'pending');
    assert.ok(await contactIdFor(app, A, ids[C], 'incoming'));
  });

  test('M3: the request reply is sent before any account lookup happens', async () => {
    const { User } = app.models;
    const original = User.findOne;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let lookups = 0;
    User.findOne = function patched(filter, ...rest) {
      if (filter?.role === 'member' && filter?.ageConfirmedAt) {
        lookups += 1;
        return { select: () => ({ lean: async () => { await gate; return original.call(User, filter, ...rest).select('_id displayName').lean(); } }) };
      }
      return original.call(this, filter, ...rest);
    };
    try {
      const res = await app.as(D).post('/contacts/requests', { email: C });
      assert.equal(res.status, 202, 'replied while the lookup is still blocked');
      assert.deepEqual(res.body, REQUEST_REPLY);
      assert.equal(await app.models.Contact.countDocuments({ pairKey: pairKey(ids[C], ids[D]) }), 0);
    } finally {
      release();
      await app.drain();
      User.findOne = original;
    }
    assert.equal(lookups, 1);
    assert.equal((await app.models.Contact.findOne({ pairKey: pairKey(ids[C], ids[D]) }).lean()).status, 'pending');
  });

  test('L1: typing/read membership and presence stop between a blocked pair', async () => {
    const { memberConversation } = await import('../src/realtime/handlers.js');
    const { queryPresence } = await import('../src/realtime/presence.js');
    const { markOnline, markOffline } = await import('../src/realtime/bus.js');
    const id = await makeContacts(app, E, B, ids);
    const convo = (await app.as(E).post('/messages/conversations', { recipientId: ids[B], body: 'hey' })).body.conversationId;
    const viewerE = await app.models.User.findById(ids[E]).lean();
    markOnline(ids[B]);
    try {
      assert.ok(await memberConversation(ids[E], convo), 'member of the DM before the block');
      assert.deepEqual(await queryPresence(viewerE, [ids[B]]), { [ids[B]]: true });
      assert.equal((await app.as(B).post(`/contacts/${id}/block`)).status, 200);
      assert.equal(await memberConversation(ids[E], convo), null, 'no typing/read events after the block');
      assert.equal(await memberConversation(ids[B], convo), null);
      assert.deepEqual(await queryPresence(viewerE, [ids[B]]), { [ids[B]]: false });
    } finally {
      markOffline(ids[B]);
    }
  });

  test('org accounts have no contacts API', async () => {
    assert.equal((await app.as(P1).get('/contacts')).status, 403);
    assert.equal((await app.as(T1).post('/contacts/requests', { email: A })).status, 403);
  });
});

describe('contact request daily limit', () => {
  let app;
  before(async () => {
    app = await bootApp({ limits: { ...NO_LIMITS, contactRequests: 2 } });
    await onboard(app);
    await allowGeneralSignup();
    await signUpMember(app, A);
  });
  after(async () => { await app?.close(); });

  test('the third request in a day is refused', async () => {
    const statuses = [];
    for (const email of ['x1@gmail.test', 'x2@gmail.test', 'x3@gmail.test']) {
      statuses.push((await app.as(A).post('/contacts/requests', { email })).status);
    }
    assert.deepEqual(statuses, [202, 202, 429]);
  });
});
