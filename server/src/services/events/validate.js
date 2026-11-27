import { httpError } from '../../utils/asyncHandler.js';
import { requireText, optionalText } from '../../utils/validate.js';
import { ORG_ROLES } from '../../models/User.js';

export const EVENT_LIMITS = Object.freeze({ TITLE: 200, DESCRIPTION: 2000, LOCATION: 200, GUESTS_MAX: 20, REMINDER_MAX: 43_200 });

export function parseDate(v, name, { required = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw httpError(400, `${name} is required.`);
    return undefined;
  }
  if (typeof v !== 'string' && typeof v !== 'number') throw httpError(400, `${name} must be a date.`);
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw httpError(400, `${name} must be a date.`);
  return d;
}

export function parseRoleList(v, name) {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((r) => !ORG_ROLES.includes(r))) throw httpError(400, `${name} must be a subset of ${ORG_ROLES.join(', ')}.`);
  return [...new Set(v)];
}

const optionalBool = (v, name) => {
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') throw httpError(400, `${name} must be a boolean.`);
  return v;
};

export function parseIntInRange(v, name, min, max) {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw httpError(400, `${name} must be a whole number from ${min} to ${max}.`);
  return n;
}

/** Validated event fields; `partial` leaves absent fields undefined. */
export function parseEventInput(b = {}, { partial = false } = {}) {
  const out = {
    title: partial && b.title === undefined ? undefined : requireText(b.title, 'title', EVENT_LIMITS.TITLE),
    description: optionalText(b.description, 'description', EVENT_LIMITS.DESCRIPTION),
    location: optionalText(b.location, 'location', EVENT_LIMITS.LOCATION),
    category: b.category === undefined ? undefined : String(b.category),
    startsAt: parseDate(b.startsAt, 'startsAt', { required: !partial }),
    endsAt: parseDate(b.endsAt, 'endsAt', { required: !partial }),
    allDay: optionalBool(b.allDay, 'allDay'),
    audienceRoles: parseRoleList(b.audienceRoles, 'audienceRoles'),
    rsvpEnabled: optionalBool(b.rsvpEnabled, 'rsvpEnabled'),
    reminderMinutesBefore: parseIntInRange(b.reminderMinutesBefore, 'reminderMinutesBefore', 0, EVENT_LIMITS.REMINDER_MAX),
  };
  if (out.startsAt && out.endsAt && out.endsAt < out.startsAt) throw httpError(400, 'endsAt must be after startsAt.');
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}
