import mongoose from 'mongoose';
import User, { ROLES } from '../../models/User.js';
import School from '../../models/School.js';
import { httpError } from '../../utils/asyncHandler.js';
import { assertId, searchRegex, isValidId } from '../../utils/validate.js';
import { safePhotoURL } from '../../utils/profile.js';
import { GENERAL_TENANT } from '../tenancy.js';

// Owner-only, read-mostly view of every account in every organization plus general accounts.
// Profiles only: no message, conversation, family-chat or safety-excerpt data ever leaves here.

export const PLATFORM_PAGE_SIZE = 50;
export const USER_STATUSES = Object.freeze(['active', 'inactive', 'pending']);
const PROFILE_FIELDS = 'displayName email photoURL role platformRole school isActive pendingApproval ageConfirmedAt deletedAt lastLoginAt createdAt';

const idStr = (x) => String(x?._id ?? x);

const STATUS_FILTERS = Object.freeze({
  active: { isActive: true, pendingApproval: { $ne: true } },
  inactive: { isActive: false, pendingApproval: { $ne: true } },
  pending: { pendingApproval: true },
});

function singleQuery(v, name) {
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string') throw httpError(400, `${name} must be a single value.`);
  return v;
}

/** org=<id> | org=general -> filter on school (validated). */
function orgFilter(raw) {
  const org = singleQuery(raw, 'org');
  if (org === undefined) return {};
  if (org === GENERAL_TENANT) return { role: 'member' };
  return { school: new mongoose.Types.ObjectId(assertId(org, 'org')) };
}

/** Parse ?q=&org=&role=&status=&cursor= into a Mongo filter (pure apart from validation). */
export function parseUserQuery(query) {
  const role = singleQuery(query.role, 'role');
  if (role && !ROLES.includes(role)) throw httpError(400, 'Invalid role.');
  const status = singleQuery(query.status, 'status');
  if (status && !USER_STATUSES.includes(status)) throw httpError(400, `status must be one of ${USER_STATUSES.join(', ')}.`);
  const cursor = singleQuery(query.cursor, 'cursor');
  if (cursor && !isValidId(cursor)) throw httpError(400, 'Invalid cursor.');
  const rx = searchRegex(singleQuery(query.q, 'q'));
  const and = [
    orgFilter(query.org),
    role ? { role } : {},
    status ? STATUS_FILTERS[status] : {},
    rx ? { $or: [{ displayName: rx }, { email: rx }] } : {},
    cursor ? { _id: { $lt: new mongoose.Types.ObjectId(cursor) } } : {},
  ].filter((f) => Object.keys(f).length);
  return and.length ? { $and: and } : {};
}

async function schoolNames(users) {
  const ids = [...new Set(users.map((u) => u.school).filter(Boolean).map(idStr))];
  const schools = ids.length ? await School.find({ _id: { $in: ids } }).select('name').lean() : [];
  return new Map(schools.map((s) => [idStr(s), s.name]));
}

/** Profile shape returned by the platform API (never firebaseUid, push subscriptions, settings or family links). */
export function platformProfile(u, names = new Map()) {
  return {
    _id: idStr(u),
    displayName: u.displayName,
    email: u.email,
    photoURL: safePhotoURL(u.photoURL),
    role: u.role,
    platformRole: u.platformRole || null,
    tenant: u.role === 'member' ? GENERAL_TENANT : (u.school ? idStr(u.school) : null),
    org: u.school ? { _id: idStr(u.school), name: names.get(idStr(u.school)) || '' } : null,
    isActive: u.isActive !== false,
    pendingApproval: Boolean(u.pendingApproval),
    ageConfirmed: Boolean(u.ageConfirmedAt),
    deleted: Boolean(u.deletedAt),
    lastLoginAt: u.lastLoginAt || null,
    createdAt: u.createdAt || null,
  };
}

/** One page (newest first, `_id` cursor). */
export async function listPlatformUsers(query) {
  const rows = await User.find(parseUserQuery(query)).select(PROFILE_FIELDS).sort({ _id: -1 }).limit(PLATFORM_PAGE_SIZE + 1).lean();
  const page = rows.slice(0, PLATFORM_PAGE_SIZE);
  const names = await schoolNames(page);
  return {
    users: page.map((u) => platformProfile(u, names)),
    nextCursor: rows.length > PLATFORM_PAGE_SIZE ? idStr(page.at(-1)) : null,
  };
}

/** One profile, or 404. */
export async function loadPlatformUser(rawId) {
  const user = await User.findById(assertId(rawId, 'user id')).select(`${PROFILE_FIELDS} firebaseUid`).lean();
  if (!user) throw httpError(404, 'User not found.');
  return user;
}

export async function platformProfileOf(user) {
  return platformProfile(user, await schoolNames([user]));
}

/** Every organization with account counts by role, plus the general-account counts. */
export async function listOrgsWithCounts() {
  const [schools, counts] = await Promise.all([
    School.find().select('name type onboardingComplete createdAt').sort({ name: 1 }).lean(),
    User.aggregate([{ $group: { _id: { school: '$school', role: '$role', active: '$isActive' }, n: { $sum: 1 } } }]),
  ]);
  const tally = (match) => counts.filter((c) => match(c._id)).reduce((acc, c) => ({
    ...acc,
    total: acc.total + c.n,
    active: acc.active + (c._id.active !== false ? c.n : 0),
    byRole: { ...acc.byRole, [c._id.role]: (acc.byRole[c._id.role] || 0) + c.n },
  }), { total: 0, active: 0, byRole: {} });
  return {
    orgs: schools.map((s) => ({ _id: idStr(s), name: s.name, type: s.type, onboardingComplete: Boolean(s.onboardingComplete), createdAt: s.createdAt, counts: tally((k) => k.school && idStr(k.school) === idStr(s)) })),
    general: tally((k) => k.role === 'member'),
  };
}
