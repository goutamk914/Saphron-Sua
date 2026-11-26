import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import { env } from '../config/env.js';
import { cleanDisplayName, cleanPhotoURL } from '../utils/profile.js';

// GET /api/auth/me - returns the current provisioned user profile.
export const getMe = asyncHandler(async (req, res) => {
  await req.user.populate([
    { path: 'children', select: 'displayName gradeLevel photoURL role' },
    { path: 'classroom', select: 'name gradeLevel' },
    { path: 'teachesClassrooms', select: 'name gradeLevel' },
  ]);
  res.json({ user: req.user.toSafeJSON ? req.user.toSafeJSON() : req.user });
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
  res.json({ user: req.user.toSafeJSON() });
});

const DEMO_ACCOUNTS_MAX = 20;

// GET /api/auth/config - public, tells the client whether demo mode is on (and, only then,
// which demo accounts exist so the sign-in page can offer them).
export const getPublicConfig = (_req, res) => {
  if (!env.demoMode) return res.json({ demoMode: false });
  const demoAccounts = String(process.env.DEMO_ACCOUNTS || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, DEMO_ACCOUNTS_MAX);
  return res.json({ demoMode: true, demoAccounts });
};

// GET /api/auth/org - the current organization (school), for header/branding.
export const getOrg = asyncHandler(async (_req, res) => {
  const School = (await import('../models/School.js')).default;
  const school = await School.findOne().lean();
  res.json({
    org: school
      ? { id: school._id, name: school.name, type: school.type, timezone: school.timezone, onboardingComplete: Boolean(school.onboardingComplete) }
      : null,
  });
});
