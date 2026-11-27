import assert from 'node:assert/strict';

// Helpers for general (member) accounts in integration tests.
export const ADULT_BIRTH_DATE = '1990-06-15';
export const OWNER = 'owner@platform.test'; // listed in PLATFORM_OWNER_EMAILS (test/helpers/env.js)
export const FLAGGED_TEXT = "this is our little secret, don't tell your parents and delete the app";

/** Turn on general sign-up for this app (env is per test process). */
export async function allowGeneralSignup() {
  const { env } = await import('../../src/config/env.js');
  env.allowSelfSignup = true;
  return env;
}

/** First sign-in creates the member; confirm 13+; returns the user id. */
export async function signUpMember(app, email, birthDate = ADULT_BIRTH_DATE) {
  const me = await app.as(email).get('/auth/me');
  assert.equal(me.status, 200, `${email} sign-up: ${JSON.stringify(me.body)}`);
  assert.equal(me.body.user.role, 'member');
  if (me.body.needsAgeCheck) {
    const age = await app.as(email).post('/auth/me/age', { birthDate });
    assert.equal(age.body.confirmed, true, `${email} age: ${JSON.stringify(age.body)}`);
  }
  return String(me.body.user._id);
}

/** The contact row id between `email` and the user with display name / id `otherId` as `email` sees it. */
export async function contactIdFor(app, email, otherId, list = 'contacts') {
  const res = await app.as(email).get('/contacts');
  const row = res.body[list].find((c) => c.user._id === otherId);
  return row?._id;
}

/** a requests b by email; b accepts. Returns the contact id. */
export async function makeContacts(app, a, b, ids) {
  const req = await app.as(a).post('/contacts/requests', { email: b });
  assert.equal(req.status, 202);
  await app.drain(); // requests are processed in the background
  const id = await contactIdFor(app, b, ids[a], 'incoming');
  assert.ok(id, `${b} sees ${a}'s request`);
  const accepted = await app.as(b).post(`/contacts/${id}/accept`);
  assert.equal(accepted.status, 200);
  return id;
}
