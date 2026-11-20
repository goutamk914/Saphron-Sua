import School from '../models/School.js';
import { effectiveSettings } from '../utils/settings.js';

// Single-organization deployments: a user without a school falls back to the org record.
export async function loadSchoolFor(user) {
  if (user?.school) {
    const school = await School.findById(user.school).lean();
    if (school) return school;
  }
  return School.findOne().lean();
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
