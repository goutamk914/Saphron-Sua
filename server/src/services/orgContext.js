import School from '../models/School.js';
import { effectiveSettings } from '../utils/settings.js';
import { isMember } from './tenancy.js';

/**
 * The user's own organization, or null. There is no fallback: a general (member) account
 * and an account without a school get null, which means the default settings policy.
 * (Works with partial user objects: only `school` and `role` are read.)
 */
export async function loadSchoolFor(user) {
  if (!user?.school || isMember(user)) return null;
  return School.findById(user.school).lean();
}

/** Memoized per request: req.school and req.effective. */
export async function schoolForRequest(req) {
  if (req.school === undefined) req.school = await loadSchoolFor(req.user);
  return req.school;
}

export async function effectiveForRequest(req) {
  if (!req.effective) req.effective = effectiveSettings(req.user, await schoolForRequest(req));
  return req.effective;
}

/** Effective settings for many users that share an org (one school query). */
export async function effectiveForUsers(users, school) {
  const org = school === undefined ? await loadSchoolFor(users[0]) : school;
  return new Map(users.map((u) => [String(u._id), effectiveSettings(u, org)]));
}
