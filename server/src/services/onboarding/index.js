import School from '../../models/School.js';
import User from '../../models/User.js';
import { httpError } from '../../utils/asyncHandler.js';
import { ensureTeacherThreads } from '../../utils/classroomThreads.js';
import { sanitizePolicies } from '../../utils/settings.js';
import { ensureDefaultChannels } from '../channelService.js';
import { validateOrg, validatePerson, validateClassroomRow, assertArray, IMPORT_LIMITS } from './validate.js';
import { upsertPeople, linkGuardians } from './people.js';
import { collectRoomSpecs, upsertClassrooms, assignStudents } from './rooms.js';

/** Validate rows; returns good rows (1-based `row`) and errors. Duplicate emails are rejected. */
function validateRows(list, validator, field) {
  const good = [];
  const errors = [];
  const seen = new Map();
  list.forEach((raw, i) => {
    const row = i + 1;
    const res = validator(raw);
    const value = res[field];
    if (res.error) return errors.push({ row, message: res.error });
    const dupKey = field === 'person' ? value.email : value.name.toLowerCase();
    if (seen.has(dupKey)) return errors.push({ row, message: `Duplicate of row ${seen.get(dupKey)}.` });
    seen.set(dupKey, row);
    return good.push({ row, [field]: value });
  });
  return { good, errors };
}

async function ensureThreadsFor(classroomIds) {
  let threads = 0;
  for (const id of classroomIds) threads += await ensureTeacherThreads(id);
  return threads;
}

// One import per school at a time (double clicks, retries); in-process because Render runs one instance.
const runningImports = new Set();

/** Run `fn` while holding the import lock for `key`; 409 when an import is already running. */
export async function withImportLock(key, fn) {
  const k = String(key || 'default');
  if (runningImports.has(k)) throw httpError(409, 'An import is already running for this organization. Try again when it finishes.');
  runningImports.add(k);
  try {
    return await fn();
  } finally {
    runningImports.delete(k);
  }
}

/**
 * Import people (+ optional classroom rows) into a school.
 * ctx: { req, allowAdmins } - admin rows are rejected unless allowAdmins is true.
 * @returns {{ summary: { created, updated, classrooms, threads }, errors: {row, section, message}[], rooms: object[] }}
 */
export async function importRoster(school, { people, classrooms }, ctx = {}) {
  const personValidator = (raw) => validatePerson(raw, { allowAdmins: ctx.allowAdmins === true });
  const peopleIn = validateRows(assertArray(people, 'people', IMPORT_LIMITS.PEOPLE_MAX), personValidator, 'person');
  const roomsIn = validateRows(assertArray(classrooms, 'classrooms', IMPORT_LIMITS.CLASSROOMS_MAX), validateClassroomRow, 'room');
  const upserted = await upsertPeople(peopleIn.good, school?._id);
  const guardians = await linkGuardians(peopleIn.good, upserted.byEmail, school?._id, { req: ctx.req });
  const specs = collectRoomSpecs(roomsIn.good, peopleIn.good);
  const rooms = await upsertClassrooms(specs, upserted.byEmail, school?._id);
  const placed = await assignStudents(peopleIn.good, upserted.byEmail, rooms.rooms);
  const threads = await ensureThreadsFor(placed.touched);
  const errors = [
    ...roomsIn.errors.map((e) => ({ ...e, section: 'classrooms' })),
    ...rooms.errors.map((message) => ({ row: null, section: 'classrooms', message })),
    ...[...peopleIn.errors, ...upserted.errors, ...guardians.errors, ...placed.errors].map((e) => ({ ...e, section: 'people' })),
  ];
  return {
    summary: { created: upserted.created + guardians.created, updated: upserted.updated, classrooms: rooms.created, threads },
    errors,
    rooms: [...rooms.rooms.values()],
  };
}

export const SECOND_ORG_MESSAGE = 'This deployment already has an organization. Creating a second organization is not supported yet.';

/**
 * The organization an admin sets up: their own, or none yet. An admin without a school may
 * only create the first organization (multi-org scoping is not finished; see docs/API_V2.md §12).
 */
export async function orgForSetup(admin) {
  if (admin.school) return School.findById(admin.school).lean();
  if (await School.exists({})) throw httpError(409, SECOND_ORG_MESSAGE);
  return null;
}

/** Attach only the admin running setup to the organization (no other account is swept in). */
export async function attachSetupAdmin(admin, orgId) {
  if (admin.school) return;
  await User.updateOne({ _id: admin._id, school: null }, { $set: { school: orgId } });
  if (typeof admin.set === 'function') admin.set('school', orgId);
}

async function upsertOrg(orgInput, existing) {
  const fields = validateOrg(orgInput || {}, { partial: Boolean(existing) });
  if (existing) {
    await School.updateOne({ _id: existing._id }, { $set: fields });
    return School.findById(existing._id).lean();
  }
  return (await School.create(fields)).toObject();
}

const CHANNEL_OPTS = ['schoolAnnouncements', 'pta', 'classChannels'];

function parseChannelOpts(raw) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw httpError(400, 'channels must be an object.');
  return Object.fromEntries(CHANNEL_OPTS.filter((k) => raw[k] !== undefined).map((k) => [k, raw[k] !== false]));
}

/** Full organization onboarding (§6). ctx: { req, allowAdmins } */
export async function runOnboarding(admin, body, ctx = {}) {
  const policies = body.policies === undefined ? undefined : sanitizePolicies(body.policies);
  const channelOpts = parseChannelOpts(body.channels);
  const existing = await orgForSetup(admin);
  const org = await upsertOrg(body.org, existing);
  if (policies) await School.updateOne({ _id: org._id }, { $set: { policies } });
  await attachSetupAdmin(admin, org._id);
  const roster = await importRoster(org, { people: body.people, classrooms: body.classrooms }, ctx);
  const channels = await ensureDefaultChannels(org, admin._id, roster.rooms, channelOpts);
  await School.updateOne({ _id: org._id }, { $set: { onboardingComplete: true } });
  const finalOrg = await School.findById(org._id).lean();
  return { org: finalOrg, summary: { ...roster.summary, channels }, errors: roster.errors };
}
