import { bootApp, onboard, ADMIN, T1, S1, P1 } from './helpers/harness.js';
import { allowGeneralSignup, signUpMember, makeContacts } from './helpers/members.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { migrateGeneralAccounts, parseArgs } from '../scripts/migrate-general-accounts.js';

// ADMIN plays the owner (the bootstrap admin who must leave the org); NEW_ADMIN takes over.
const NEW_ADMIN = 'new.admin@test.org';
const LEGACY_TEACHER = 'legacy.teacher@test.org';
const M1 = 'early.member@gmail.test';
const M2 = 'early.friend@gmail.test';
const NEW_INDEX = 'school_1_role_1_isActive_1';
const NEW_COLLECTIONS = ['agelockouts', 'accountreports'];
const SERVER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_TIMEOUT_MS = 90_000;

/** Run the CLI as a child process (dry run unless args say otherwise). */
function runCli(args, env) {
  return new Promise((resolve) => {
    execFile(process.execPath, ['scripts/migrate-general-accounts.js', ...args], { cwd: SERVER_DIR, env, timeout: CLI_TIMEOUT_MS },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  });
}

describe('migrate-general-accounts argument parsing (pure)', () => {
  test('reads --owner, --org-admin, --apply and --backup-dir; dry run by default', () => {
    const dry = parseArgs(['--owner', 'a@x.test', '--org-admin', 'b@x.test']);
    assert.equal(dry.apply, false);
    assert.equal(dry.ownerEmail, 'a@x.test');
    assert.equal(dry.orgAdminEmail, 'b@x.test');
    const wet = parseArgs(['--apply', '--owner', 'a@x.test', '--org-admin', 'b@x.test', '--backup-dir', '/tmp/x']);
    assert.equal(wet.apply, true);
    assert.equal(wet.backupDir, '/tmp/x');
  });
});

describe('migrate-general-accounts (in-memory database)', () => {
  let app;
  let ids;
  let orgId;
  let backupDir;
  let legacy;
  const args = (apply) => ({ ownerEmail: ADMIN, orgAdminEmail: NEW_ADMIN, apply, backupDir });
  const snapshot = async () => JSON.stringify(await Promise.all([
    app.models.User.find().sort({ _id: 1 }).lean(),
    app.models.Conversation.find().sort({ _id: 1 }).lean(),
    app.models.Classroom.find().sort({ _id: 1 }).lean(),
  ]));

  before(async () => {
    app = await bootApp();
    ({ ids } = await onboard(app));
    orgId = String((await app.models.User.findById(ids[ADMIN]).lean()).school);
    backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saphron-migration-test-'));
    // Seed legacy rows written before every org row carried a school, plus early general accounts.
    const teacher = await app.models.User.create({ email: LEGACY_TEACHER, displayName: 'Legacy Teacher', role: 'teacher' });
    const convo = await app.models.Conversation.create({ type: 'dm', participants: [ids[T1], ids[S1]], createdBy: ids[T1] });
    const group = await app.models.Conversation.create({
      type: 'group', name: 'Office', participants: [ids[ADMIN], ids[T1], ids[P1]], admins: [ids[ADMIN]], createdBy: ids[ADMIN], school: orgId,
    });
    const room = await app.models.Classroom.create({ name: 'Old Room', gradeLevel: '1', teacher: ids[ADMIN], students: [ids[S1]] });
    await allowGeneralSignup();
    ids[M1] = await signUpMember(app, M1);
    ids[M2] = await signUpMember(app, M2);
    await makeContacts(app, M1, M2, ids);
    const memberDm = await app.as(M1).post('/messages/conversations', { recipientId: ids[M2], body: 'hello' });
    legacy = { teacher: teacher._id, convo: convo._id, group: group._id, room: room._id, memberDm: memberDm.body.conversationId };
  });
  after(async () => {
    await app?.close();
    fs.rmSync(backupDir, { recursive: true, force: true });
  });

  const collectionNames = async () => (await app.models.User.db.db.listCollections().toArray()).map((c) => c.name).sort();
  const userIndexNames = async () => (await app.models.User.collection.indexes()).map((i) => i.name);

  test('a dry run reports the changes and writes nothing', async () => {
    // M6: start without the new collections and index, so a dry run that created them would show.
    for (const name of NEW_COLLECTIONS) await app.models.User.db.db.dropCollection(name).catch(() => {});
    await app.models.User.collection.dropIndex(NEW_INDEX);
    const collectionsBefore = await collectionNames();
    const before = await snapshot();
    const result = await migrateGeneralAccounts(args(false));
    assert.equal(result.applied, false);
    assert.equal(result.changed, true);
    assert.equal(result.backupFile, null);
    assert.equal(result.summary.orgAdmin, 'create');
    assert.equal(result.summary.owner, 'convert');
    assert.ok(result.summary.backfill.users >= 1);
    assert.ok(result.summary.backfill.conversations >= 1);
    assert.ok(result.summary.backfill.classrooms >= 1);
    assert.equal(await snapshot(), before, 'database unchanged');
    assert.deepEqual(fs.readdirSync(backupDir), []);
    assert.deepEqual(await collectionNames(), collectionsBefore, 'M6: no collection created');
    assert.ok(!(await userIndexNames()).includes(NEW_INDEX), 'M6: no index created');
  });

  test('M6: the CLI turns off autoCreate/autoIndex, so connecting creates nothing', async () => {
    const conn = app.models.User.db;
    const fresh = `migration_cli_${Date.now()}`;
    const env = { ...process.env, SAPHRON_SKIP_DOTENV: '1', MONGODB_URI: `mongodb://${conn.host}:${conn.port}/${fresh}` };
    const res = await runCli(['--owner', ADMIN, '--org-admin', NEW_ADMIN], env);
    assert.notEqual(res.code, 0);
    assert.match(res.stderr, /exactly one organization, found 0/);
    const created = await conn.getClient().db(fresh).listCollections().toArray();
    assert.deepEqual(created.map((c) => c.name), [], 'the fresh database is still empty');
  });

  test('L5: refuses to promote an existing general account to org admin', async () => {
    await assert.rejects(() => migrateGeneralAccounts({ ...args(false), orgAdminEmail: M1 }), /is a general account/);
  });

  test('apply: backs up first (mode 600), makes the org admin, moves the owner out and backfills org rows', async () => {
    const result = await migrateGeneralAccounts(args(true));
    assert.equal(result.applied, true);
    assert.ok(result.backupFile && fs.existsSync(result.backupFile));
    assert.equal(fs.statSync(result.backupFile).mode & 0o777, 0o600);
    assert.ok((await userIndexNames()).includes(NEW_INDEX), 'indexes are created on --apply');
    for (const name of NEW_COLLECTIONS) assert.ok((await collectionNames()).includes(name), name);
    const backup = JSON.parse(fs.readFileSync(result.backupFile, 'utf8'));
    assert.ok(backup.collections.users.some((u) => u.email === ADMIN && u.role === 'admin'), 'owner backed up before the change');

    const newAdmin = await app.models.User.findOne({ email: NEW_ADMIN }).lean();
    assert.equal(newAdmin.role, 'admin');
    assert.equal(String(newAdmin.school), orgId);
    assert.equal(newAdmin.isActive, true);

    const owner = await app.models.User.findById(ids[ADMIN]).lean();
    assert.equal(owner.role, 'member');
    assert.equal(owner.school ?? null, null);
    assert.equal(owner.bootstrapOwner, undefined);
    assert.deepEqual([owner.children, owner.guardians], [[], []]);
    assert.equal(await app.models.Conversation.countDocuments({ school: orgId, participants: owner._id }), 0);
    assert.ok(!(await app.models.Conversation.findById(legacy.group).lean()).admins.map(String).includes(ids[ADMIN]));
    const room = await app.models.Classroom.findById(legacy.room).lean();
    assert.equal(String(room.school), orgId);
    assert.equal(String(room.teacher), String(newAdmin._id), 'classes taught by the owner go to the new admin');

    assert.equal(String((await app.models.User.findById(legacy.teacher).lean()).school), orgId);
    assert.equal(String((await app.models.Conversation.findById(legacy.convo).lean()).school), orgId);
    assert.equal((await app.models.Conversation.findById(legacy.memberDm).lean()).school ?? null, null, 'member conversations stay general');
    for (const email of [M1, M2]) assert.equal((await app.models.User.findOne({ email }).lean()).school ?? null, null);
  });

  test('a second run is a no-op', async () => {
    const before = await snapshot();
    const result = await migrateGeneralAccounts(args(true));
    assert.equal(result.changed, false);
    assert.equal(result.applied, false);
    assert.equal(result.backupFile, null);
    assert.equal(await snapshot(), before);
    assert.equal(fs.readdirSync(backupDir).length, 1, 'no second backup');
  });

  test('after the migration the moved owner is walled off from the org', async () => {
    const res = await app.as(ADMIN).get('/admin/users');
    assert.equal(res.status, 403);
    assert.equal((await app.as(NEW_ADMIN).get('/admin/users')).status, 200);
  });

  test('refuses to run unless there is exactly one organization', async () => {
    const second = await app.models.School.create({ name: 'Another School' });
    try {
      await assert.rejects(() => migrateGeneralAccounts(args(false)), /exactly one organization/);
    } finally {
      await app.models.School.deleteOne({ _id: second._id });
    }
    await assert.rejects(() => migrateGeneralAccounts({ ...args(false), orgAdminEmail: ADMIN }), /different accounts/);
  });
});
