import { bootApp } from './helpers/harness.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

let app;

before(async () => { app = await bootApp(); });
after(async () => { await app?.close(); });

test('L-8: two concurrent first sign-ins on an empty database produce exactly one admin', async () => {
  // Arrange
  const emails = ['first@test.org', 'second@test.org', 'third@test.org'];
  // Act
  const results = await Promise.all(emails.map((email) => app.as(email).get('/auth/me')));
  // Assert
  const admins = await app.models.User.find({ role: 'admin' }).lean();
  assert.equal(admins.length, 1);
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.ok(results.filter((r) => r.status !== 200).every((r) => r.status === 403));
  assert.equal(await app.models.User.countDocuments(), 1);
});

test('L-8: the same person firing parallel first requests gets their admin account on every request', async () => {
  // Arrange: back to an empty database
  await app.models.User.deleteMany({});
  // Act
  const results = await Promise.all([1, 2, 3, 4].map(() => app.as('owner@test.org').get('/auth/me')));
  // Assert
  assert.ok(results.every((r) => r.status === 200), `statuses: ${results.map((r) => r.status)}`);
  assert.ok(results.every((r) => r.body.user.role === 'admin'));
  assert.equal(await app.models.User.countDocuments(), 1);
});

test('C-AU-1: on an empty database a sign-in NOT on BOOTSTRAP_ADMIN_EMAILS gets 403 and creates nothing', async () => {
  // Arrange
  await app.models.User.deleteMany({});
  // Act
  const res = await app.as('stranger@else.org').get('/auth/me');
  // Assert
  assert.equal(res.status, 403);
  assert.equal(res.body.error, "This organization hasn't been set up yet.");
  assert.equal(await app.models.User.countDocuments(), 0);
});

test('C-AU-1: mayBootstrap matches the allowlist case-insensitively and nothing else', async () => {
  // Arrange
  const { mayBootstrap } = await import('../src/services/accounts/provision.js');
  // Act / Assert
  assert.equal(mayBootstrap({ email: 'Owner@Test.org' }, ['owner@test.org']), true);
  assert.equal(mayBootstrap({ email: 'owner@test.org' }, []), false);
  assert.equal(mayBootstrap({ email: '' }, ['owner@test.org']), false);
});
