import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import { env } from '../config/env.js';
import { cleanDisplayName, cleanPhotoURL } from '../utils/profile.js';
import { schoolForRequest } from '../services/orgContext.js';
import { needsAgeCheck } from '../middleware/auth.js';
import { confirmAge } from '../services/accounts/ageGate.js';

/** The safe user payload plus `needsAgeCheck` (true until a general account confirms it is 13+) and a non-null-safe `platformRole`. */
function mePayload(user) {
  const needs = needsAgeCheck(user);
  return { user: { ...user.toSafeJSON(), platformRole: user.platformRole || null, needsAgeCheck: needs }, needsAgeCheck: needs };
}

// GET /api/auth/me - returns the current provisioned user profile.
export const getMe = asyncHandler(async (req, res) => {
  await req.user.populate([
    { path: 'children', select: 'displayName gradeLevel photoURL role' },
    { path: 'classroom', select: 'name gradeLevel' },
    { path: 'teachesClassrooms', select: 'name gradeLevel' },
  ]);
  res.json(mePayload(req.user));
});

// POST /api/auth/me/age { birthDate: "YYYY-MM-DD" } - general accounts only. The date is never stored.
export const postAge = asyncHandler(async (req, res) => {
  const result = await confirmAge(req, req.body?.birthDate);
  if (!result.confirmed) return res.json({ confirmed: false, removed: true, message: result.message });
  return res.json({ confirmed: true, ...mePayload(result.user) });
});

const PROFILE_FIELDS = { displayName: cleanDisplayName, photoURL: cleanPhotoURL };

/** Validated { displayName?, photoURL? } patch. Students may not change either (admins set them). */
function parseProfilePatch(user, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'Body must be an object.');
  const keys = Object.keys(PROFILE_FIELDS).filter((k) => body[k] !== undefined);
  if (keys.length && user.role === 'student') throw httpError(403, 'Students cannot change their name or photo. Ask your school.');
  return Object.fromEntries(keys.map((k) => [k, PROFILE_FIELDS[k](body[k])]));
}

// PATCH /api/auth/me - limited self-service profile updates (never role).
export const updateMe = asyncHandler(async (req, res) => {
  const patch = parseProfilePatch(req.user, req.body);
  if (Object.keys(patch).length) {
    req.user.set(patch);
    await req.user.save();
  }
  res.json(mePayload(req.user));
});

const DEMO_ACCOUNTS_MAX = 20;

// GET /api/auth/config - public, tells the client whether demo mode is on (and, only then,
// which demo accounts exist so the sign-in page can offer them).
export const getPublicConfig = (_req, res) => {
  if (!env.demoMode) return res.json({ demoMode: false });
  const demoAccounts = String(process.env.DEMO_ACCOUNTS || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, DEMO_ACCOUNTS_MAX);
  return res.json({ demoMode: true, demoAccounts });
};

// GET /api/auth/org - the user's own organization (school), for header/branding; null for a general account.
export const getOrg = asyncHandler(async (req, res) => {
  const school = await schoolForRequest(req);
  res.json({
    org: school
      ? { id: school._id, name: school.name, type: school.type, timezone: school.timezone, onboardingComplete: Boolean(school.onboardingComplete) }
      : null,
  });
});
