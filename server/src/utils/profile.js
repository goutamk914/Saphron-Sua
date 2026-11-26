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

// Avatars are fetched by every viewer's device, so only identity-provider photo hosts
// are allowed (no tracking pixels / IP harvesting via attacker-controlled URLs).
export const PHOTO_HOSTS = Object.freeze(['lh3.googleusercontent.com', 'graph.microsoft.com']);

/** The URL when it is an https URL on an allowed photo host, else '' (used on read and write). */
export function safePhotoURL(v) {
  if (typeof v !== 'string' || !v || v.length > PROFILE_LIMITS.PHOTO_URL_MAX) return '';
  try {
    const u = new URL(v.trim());
    const ok = u.protocol === 'https:' && !u.username && !u.password && !u.port && PHOTO_HOSTS.includes(u.hostname.toLowerCase());
    return ok ? u.toString() : '';
  } catch {
    return '';
  }
}

/** Strip a disallowed photoURL from a lean user-like object (returns a new object). */
export const withSafePhoto = (u) => (u && typeof u === 'object' && 'photoURL' in u ? { ...u, photoURL: safePhotoURL(u.photoURL) } : u);

/** An https URL on an allowed photo host (at most 500 characters), or '' to clear the photo. */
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
  const safe = safePhotoURL(url);
  if (!safe) throw httpError(400, `photoURL must be hosted on ${PHOTO_HOSTS.join(' or ')}.`);
  return safe;
}
