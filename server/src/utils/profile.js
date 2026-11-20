import { httpError } from './asyncHandler.js';

// Self-service profile field validation (PATCH /api/auth/me).
export const PROFILE_LIMITS = Object.freeze({ DISPLAY_NAME_MAX: 60, PHOTO_URL_MAX: 500 });

// C0/C1 control characters plus bidi overrides/isolates (used to spoof how a name renders).
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const UNSAFE_CHARS_RE = /[\u0000-\u001F\u007F-\u009F‪-‮⁦-⁩‎‏]/g;

/** Trimmed display name with control/bidi characters removed; 1-60 characters. */
export function cleanDisplayName(v) {
  if (typeof v !== 'string') throw httpError(400, 'displayName must be a string.');
  const name = v.replace(UNSAFE_CHARS_RE, '').replace(/\s+/g, ' ').trim();
  if (name.length < 1 || name.length > PROFILE_LIMITS.DISPLAY_NAME_MAX) {
    throw httpError(400, `displayName must be 1-${PROFILE_LIMITS.DISPLAY_NAME_MAX} characters.`);
  }
  return name;
}

/** An https URL of at most 500 characters, or '' to clear the photo. */
export function cleanPhotoURL(v) {
  if (typeof v !== 'string') throw httpError(400, 'photoURL must be a string.');
  const url = v.trim();
  if (url === '') return '';
  if (url.length > PROFILE_LIMITS.PHOTO_URL_MAX) throw httpError(400, `photoURL must be at most ${PROFILE_LIMITS.PHOTO_URL_MAX} characters.`);
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw httpError(400, 'photoURL must be a valid https URL.');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw httpError(400, 'photoURL must be a valid https URL.');
  return url;
}
