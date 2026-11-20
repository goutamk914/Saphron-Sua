import mongoose from 'mongoose';
import { httpError } from './asyncHandler.js';

export const LIMITS = Object.freeze({
  MESSAGE_BODY_MAX: 4000,
  GROUP_NAME_MAX: 80,
  CHANNEL_NAME_MAX: 80,
  DESCRIPTION_MAX: 500,
  CLIENT_ID_MAX: 100,
  GROUP_MEMBERS_MAX: 100,
  DISPLAY_NAME_MAX: 120,
  SEARCH_QUERY_MAX: 100,
  NOTE_MAX: 2000,
  PAGE_DEFAULT: 50,
  PAGE_MAX: 100,
  ID_LIST_MAX: 500,
});

// No whitespace, and none of , ; < > " (they would let one "address" smuggle in more
// recipients or display names when handed to a mail transport).
const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const EMAIL_MAX = 254;

export const isValidId = (v) => typeof v === 'string' || v instanceof mongoose.Types.ObjectId
  ? mongoose.isValidObjectId(v) && String(v).length === 24
  : false;

export function assertId(v, name = 'id') {
  if (!isValidId(v)) throw httpError(400, `Invalid ${name}.`);
  return String(v);
}

export function toIdList(v, name = 'ids', max = LIMITS.ID_LIST_MAX) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw httpError(400, `${name} must be an array.`);
  if (v.length > max) throw httpError(400, `${name} may contain at most ${max} entries.`);
  return [...new Set(v.map((id) => assertId(id, name)))];
}

export function requireText(v, name, max, { min = 1 } = {}) {
  if (typeof v !== 'string') throw httpError(400, `${name} is required.`);
  const trimmed = v.trim();
  if (trimmed.length < min) throw httpError(400, `${name} is required.`);
  if (trimmed.length > max) throw httpError(400, `${name} must be at most ${max} characters.`);
  return trimmed;
}

export function optionalText(v, name, max) {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw httpError(400, `${name} must be a string.`);
  const trimmed = v.trim();
  if (trimmed.length > max) throw httpError(400, `${name} must be at most ${max} characters.`);
  return trimmed;
}

export const isEmail = (v) => typeof v === 'string' && v.length <= EMAIL_MAX && EMAIL_RE.test(v.trim());

export const normalizeEmail = (v) => String(v || '').trim().toLowerCase();

/** Escape a user string for safe literal use inside a RegExp. */
export const escapeRegExp = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function searchRegex(q) {
  if (q === undefined || q === null || q === '') return null;
  const text = optionalText(String(q), 'q', LIMITS.SEARCH_QUERY_MAX);
  return text ? new RegExp(escapeRegExp(text), 'i') : null;
}

export function parseLimit(v, def = LIMITS.PAGE_DEFAULT, max = LIMITS.PAGE_MAX) {
  if (v === undefined || v === '') return def;
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n) || n < 1) throw httpError(400, 'limit must be a positive integer.');
  return Math.min(n, max);
}

export function parseBefore(v) {
  if (v === undefined || v === '') return undefined;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw httpError(400, 'before must be an ISO date.');
  return d;
}

/** Optional single-valued query param restricted to `allowed` (rejects arrays/objects from ?a=1&a=2). */
export function optionalQueryEnum(v, name, allowed) {
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string' || !allowed.includes(v)) throw httpError(400, `Invalid ${name}.`);
  return v;
}

/** Optional single-valued ObjectId query param. */
export function optionalQueryId(v, name) {
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string') throw httpError(400, `Invalid ${name}.`);
  return assertId(v, name);
}

export function parseBool(v, name) {
  if (typeof v !== 'boolean') throw httpError(400, `${name} must be a boolean.`);
  return v;
}

export const sameId = (a, b) => a != null && b != null && String(a._id ?? a) === String(b._id ?? b);
export const idIn = (list, id) => (list || []).some((x) => sameId(x, id));
