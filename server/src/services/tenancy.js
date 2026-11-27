// Tenancy: every account belongs to exactly one tenant, either its organization (school)
// or "general" (a member account with no school). Users may only ever reach users in the
// same tenant. These helpers are pure (no database access) and are the single place that
// decides what "same organization" means. There is no lenient fallback: an org-role account
// without a school (legacy data, see scripts/migrate-general-accounts.js) matches nobody.
import { MEMBER_ROLE, ORG_ROLES } from '../models/User.js';

export const GENERAL_TENANT = 'general';

const idStr = (x) => String(x?._id ?? x);

/** Filter that matches no document (used when a tenant cannot be determined). */
export const MATCH_NOTHING = Object.freeze({ _id: null });

export const isMember = (user) => user?.role === MEMBER_ROLE;
export const isOrgRole = (role) => ORG_ROLES.includes(role);
export const isPlatformOwner = (user) => isMember(user) && user?.platformRole === 'owner' && user?.isActive !== false;

/**
 * @param {{ role?: string, school?: unknown }} user
 * @returns {string|null} the org id, 'general' for a member, or null when unassigned
 */
export function tenantOf(user) {
  if (!user) return null;
  if (isMember(user)) return GENERAL_TENANT;
  if (!isOrgRole(user.role) || !user.school) return null;
  return idStr(user.school);
}

/** True when both users are in the same, known tenant. */
export function sameTenant(a, b) {
  const ta = tenantOf(a);
  return ta !== null && ta === tenantOf(b);
}

/** Every person in the list shares one tenant (empty list: true). */
export function oneTenant(people) {
  if (!people.length) return true;
  return people.every((p) => sameTenant(p, people[0]));
}

/** Mongo filter for the users in `user`'s tenant. */
export function tenantUserFilter(user) {
  const tenant = tenantOf(user);
  if (tenant === GENERAL_TENANT) return { school: null, role: MEMBER_ROLE };
  if (tenant === null) return { ...MATCH_NOTHING };
  return { school: user.school?._id ?? user.school, role: { $in: [...ORG_ROLES] } };
}

/** Strict org filter for documents with a `school` field; no id matches nothing. */
export const orgScope = (schoolId) => (schoolId ? { school: schoolId?._id ?? schoolId } : { ...MATCH_NOTHING });

/** True when a document's `school` is this org (both must be set). */
export const sameSchool = (a, b) => Boolean(a && b) && idStr(a) === idStr(b);
