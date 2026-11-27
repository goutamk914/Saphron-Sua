#!/usr/bin/env node
// One-off migration to general accounts + a strict tenant wall (docs/API_V2.md §12).
//
//   node scripts/migrate-general-accounts.js --owner <email> --org-admin <email>            # dry run (default)
//   node scripts/migrate-general-accounts.js --owner <email> --org-admin <email> --apply    # write
//   options: --backup-dir <dir> (default ~/saphron-migration-backups)
//
// What it does (only with --apply; a dry run prints the same counts and writes nothing):
//  0. Refuses to run unless the database has exactly one organization.
//  1. Writes a chmod-600 EJSON backup of every document it will modify.
//  2. Backfills school = <the org> on org rows that still have none: users with an org role,
//     conversations without general-account participants, classrooms, safety alerts about
//     org accounts, parent codes.
//  3. Makes --org-admin an active admin of the org (creating the account if missing; it is
//     bound to a sign-in by verified email on first sign-in). It refuses to promote an
//     existing general (member) account: that person would carry member chats into the org.
//  4. Converts --owner into a general account (role member, no school): clears bootstrapOwner,
//     children, guardians and classroom links, and removes it from the org's conversations and
//     classrooms, and from any DM or group that has someone outside the general tenant. Its
//     messages are kept. platformRole is set at sign-in from PLATFORM_OWNER_EMAILS.
//  5. Creates the new indexes (only here: the CLI turns off mongoose autoIndex/autoCreate, so a
//     dry run creates no collection or index).
// Idempotent: a second run finds nothing to change and writes nothing.
// It connects with MONGODB_URI from the environment. Run it against production only as
// described in the rollout plan (dry run first, then --apply after approval).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import User, { ORG_ROLES } from '../src/models/User.js';
import School from '../src/models/School.js';
import Conversation from '../src/models/Conversation.js';
import Classroom from '../src/models/Classroom.js';
import SafetyAlert from '../src/models/SafetyAlert.js';
import ParentCode from '../src/models/ParentCode.js';
import Contact from '../src/models/Contact.js';
import AccountReport from '../src/models/AccountReport.js';
import AgeLockout from '../src/models/AgeLockout.js';
import { isEmail, normalizeEmail } from '../src/utils/validate.js';
import { leaveOtherTenantChats } from '../src/services/messaging/detach.js';

const BACKUP_MODE = 0o600;
const BACKUP_DIR_MODE = 0o700;
export const DEFAULT_BACKUP_DIR = path.join(os.homedir(), 'saphron-migration-backups');
const { EJSON } = mongoose.mongo.BSON;

const idStr = (x) => String(x?._id ?? x);
const sameId = (a, b) => Boolean(a && b) && idStr(a) === idStr(b);

/** Exactly one organization, or throw. */
async function loadSingleOrg() {
  const orgs = await School.find().select('_id name').lean();
  if (orgs.length !== 1) throw new Error(`Expected exactly one organization, found ${orgs.length}. Aborting without changes.`);
  return orgs[0];
}

function checkEmails(ownerEmail, orgAdminEmail) {
  const owner = normalizeEmail(ownerEmail);
  const orgAdmin = normalizeEmail(orgAdminEmail);
  if (!isEmail(owner) || !isEmail(orgAdmin)) throw new Error('Both --owner and --org-admin must be valid emails.');
  if (owner === orgAdmin) throw new Error('--owner and --org-admin must be different accounts.');
  return { owner, orgAdmin };
}

/** Filters for every document the migration touches (computed before any write). */
function buildFilters(org, owner, memberIds) {
  const ownerId = owner?._id;
  const notMemberConvo = { participants: { $nin: memberIds } };
  return {
    users: { school: null, role: { $in: [...ORG_ROLES] }, ...(ownerId ? { _id: { $ne: ownerId } } : {}) },
    conversations: { school: null, ...notMemberConvo },
    classrooms: { school: null },
    safetyAlerts: { school: null, student: { $nin: memberIds } },
    parentCodes: { school: null },
    ownerConversations: ownerId
      ? { school: { $in: [org._id, null] }, ...notMemberConvo, $or: [{ participants: ownerId }, { admins: ownerId }, { 'channel.managers': ownerId }] }
      : null,
    ownerClassrooms: ownerId ? { $or: [{ students: ownerId }, { teacher: ownerId }] } : null,
    familyLinks: ownerId ? { $or: [{ children: ownerId }, { guardians: ownerId }] } : null,
  };
}

function orgAdminAction(user, org) {
  if (!user) return 'create';
  const ok = user.role === 'admin' && sameId(user.school, org._id) && user.isActive !== false && !user.pendingApproval && !user.platformRole;
  return ok ? 'none' : 'promote';
}

function ownerAction(user) {
  if (!user) return 'missing';
  const clean = user.role === 'member' && !user.school && !user.bootstrapOwner
    && !(user.children || []).length && !(user.guardians || []).length && !user.classroom && !(user.teachesClassrooms || []).length;
  return clean ? 'none' : 'convert';
}

const findAll = (Model, filter) => (filter ? Model.find(filter).lean() : Promise.resolve([]));

/** Read-only: what would change, plus the full documents to back up. */
async function planMigration(emails) {
  const org = await loadSingleOrg();
  const [orgAdmin, owner] = await Promise.all([User.findOne({ email: emails.orgAdmin }).lean(), User.findOne({ email: emails.owner }).lean()]);
  if (orgAdmin?.role === 'member') {
    throw new Error(`--org-admin ${emails.orgAdmin} is a general account. Refusing to promote it into the organization `
      + '(it would bring general-account chats along). Use a different email, or have the person join with a parent access code.');
  }
  const memberIds = await User.find({ role: 'member' }).distinct('_id');
  const filters = buildFilters(org, owner, memberIds);
  const [users, conversations, classrooms, safetyAlerts, parentCodes, ownerConversations, ownerClassrooms, familyLinks] = await Promise.all([
    findAll(User, filters.users), findAll(Conversation, filters.conversations), findAll(Classroom, filters.classrooms),
    findAll(SafetyAlert, filters.safetyAlerts), findAll(ParentCode, filters.parentCodes), findAll(Conversation, filters.ownerConversations),
    findAll(Classroom, filters.ownerClassrooms), findAll(User, filters.familyLinks),
  ]);
  const actions = { orgAdmin: orgAdminAction(orgAdmin, org), owner: ownerAction(owner) };
  const docs = { users, conversations, classrooms, safetyAlerts, parentCodes, ownerConversations, ownerClassrooms, familyLinks };
  return { org, orgAdmin, owner, filters, actions, docs };
}

function summarize(plan) {
  const { docs, actions } = plan;
  return {
    org: { _id: idStr(plan.org), name: plan.org.name },
    orgAdmin: actions.orgAdmin,
    owner: actions.owner,
    backfill: {
      users: docs.users.length,
      conversations: docs.conversations.length,
      classrooms: docs.classrooms.length,
      safetyAlerts: docs.safetyAlerts.length,
      parentCodes: docs.parentCodes.length,
    },
    ownerCleanup: { conversations: docs.ownerConversations.length, classrooms: docs.ownerClassrooms.length, familyLinks: docs.familyLinks.length },
  };
}

function hasChanges(summary) {
  const counts = [...Object.values(summary.backfill), ...Object.values(summary.ownerCleanup)];
  return summary.orgAdmin !== 'none' || summary.owner === 'convert' || counts.some((n) => n > 0);
}

/** Dedupe documents by _id per collection for the backup. */
function backupPayload(plan) {
  const uniqueById = (rows) => [...new Map(rows.map((r) => [idStr(r), r])).values()];
  const { docs } = plan;
  const people = [plan.orgAdmin, plan.owner].filter(Boolean);
  return {
    createdAt: new Date(),
    org: plan.org,
    collections: {
      users: uniqueById([...people, ...docs.users, ...docs.familyLinks]),
      conversations: uniqueById([...docs.conversations, ...docs.ownerConversations]),
      classrooms: uniqueById([...docs.classrooms, ...docs.ownerClassrooms]),
      safetyalerts: docs.safetyAlerts,
      parentcodes: docs.parentCodes,
    },
  };
}

/** Write the backup readable only by the current user (mode 600). Returns the file path. */
export function writeBackup(payload, backupDir, now = new Date()) {
  fs.mkdirSync(backupDir, { recursive: true, mode: BACKUP_DIR_MODE });
  const file = path.join(backupDir, `migrate-general-accounts-${now.toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, EJSON.stringify(payload, null, 2, { relaxed: false }), { mode: BACKUP_MODE, flag: 'wx' });
  fs.chmodSync(file, BACKUP_MODE);
  return file;
}

async function backfill(plan) {
  const { filters, org } = plan;
  const set = { $set: { school: org._id } };
  await User.updateMany(filters.users, set);
  await Conversation.updateMany(filters.conversations, set);
  await Classroom.updateMany(filters.classrooms, set);
  await SafetyAlert.updateMany(filters.safetyAlerts, set);
  await ParentCode.updateMany(filters.parentCodes, set);
}

async function ensureOrgAdmin(plan, email) {
  const { org, actions } = plan;
  if (actions.orgAdmin === 'create') {
    const doc = await User.create({ email, displayName: email.split('@')[0], role: 'admin', school: org._id, isActive: true });
    return doc._id;
  }
  if (actions.orgAdmin === 'promote') {
    await User.updateOne({ _id: plan.orgAdmin._id }, {
      $set: { role: 'admin', school: org._id, isActive: true, pendingApproval: false }, $unset: { platformRole: 1 },
    });
  }
  return plan.orgAdmin._id;
}

async function detachOwner(plan, orgAdminId) {
  const ownerId = plan.owner._id;
  const roomsTaught = plan.docs.ownerClassrooms.filter((r) => sameId(r.teacher, ownerId)).map((r) => r._id);
  await Conversation.updateMany(plan.filters.ownerConversations, { $pull: { participants: ownerId, admins: ownerId, 'channel.managers': ownerId } });
  await Classroom.updateMany({ students: ownerId }, { $pull: { students: ownerId } });
  if (roomsTaught.length) {
    await Classroom.updateMany({ _id: { $in: roomsTaught } }, { $set: { teacher: orgAdminId } });
    await User.updateOne({ _id: orgAdminId }, { $addToSet: { teachesClassrooms: { $each: roomsTaught } } });
  }
  await User.updateMany({ children: ownerId }, { $pull: { children: ownerId } });
  await User.updateMany({ guardians: ownerId }, { $pull: { guardians: ownerId } });
  await User.updateOne({ _id: ownerId }, {
    $set: { role: 'member', children: [], guardians: [], guardianHolds: [], teachesClassrooms: [], pendingApproval: false },
    $unset: { school: 1, bootstrapOwner: 1, classroom: 1, gradeLevel: 1 },
  });
  await leaveOtherTenantChats({ _id: ownerId, role: 'member', school: null });
}

async function createIndexes() {
  for (const Model of [User, Contact, AccountReport, AgeLockout]) await Model.createIndexes();
}

/**
 * Run the migration against the current mongoose connection.
 * @param {{ ownerEmail: string, orgAdminEmail: string, apply?: boolean, backupDir?: string }} opts
 * @returns {Promise<{ applied: boolean, changed: boolean, summary: object, backupFile: string|null }>}
 */
export async function migrateGeneralAccounts({ ownerEmail, orgAdminEmail, apply = false, backupDir = DEFAULT_BACKUP_DIR }) {
  const emails = checkEmails(ownerEmail, orgAdminEmail);
  const plan = await planMigration(emails);
  const summary = summarize(plan);
  const changed = hasChanges(summary);
  if (!apply || !changed) return { applied: false, changed, summary, backupFile: null };
  const backupFile = writeBackup(backupPayload(plan), backupDir);
  await backfill(plan);
  const orgAdminId = await ensureOrgAdmin(plan, emails.orgAdmin);
  if (plan.actions.owner === 'convert') await detachOwner(plan, orgAdminId);
  await createIndexes();
  return { applied: true, changed, summary, backupFile };
}

/** --owner a --org-admin b [--apply] [--backup-dir d] (pure; exported for tests). */
export function parseArgs(argv) {
  const value = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    ownerEmail: value('--owner'),
    orgAdminEmail: value('--org-admin'),
    apply: argv.includes('--apply'),
    backupDir: value('--backup-dir') || DEFAULT_BACKUP_DIR,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI must be set explicitly for this migration.');
  // Never let connecting create collections or indexes (a dry run must write nothing);
  // --apply creates the indexes explicitly after the backup.
  mongoose.set('autoIndex', false);
  mongoose.set('autoCreate', false);
  const { connectDB, disconnectDB } = await import('../src/config/db.js');
  await connectDB(process.env.MONGODB_URI);
  try {
    const result = await migrateGeneralAccounts(args);
    console.log(JSON.stringify({ mode: args.apply ? 'apply' : 'dry-run', ...result }, null, 2));
  } finally {
    await disconnectDB();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`[migrate-general-accounts] ${err.message}`);
    process.exit(1);
  });
}
