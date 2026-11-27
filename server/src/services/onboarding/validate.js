import { ORG_ROLES } from '../../models/User.js';
import { ORG_TYPES, STAFF_STUDENT_SCOPES } from '../../models/School.js';
import { httpError } from '../../utils/asyncHandler.js';
import { LIMITS, isEmail, normalizeEmail } from '../../utils/validate.js';

export const IMPORT_LIMITS = Object.freeze({ PEOPLE_MAX: 5000, CLASSROOMS_MAX: 500, GUARDIANS_MAX: 6 });
const FIELD_MAX = { name: 120, emailDomain: 253, address: 300, phone: 40, website: 300, timezone: 64, classroom: 80, grade: 20 };

const str = (v) => (typeof v === 'string' ? v.trim() : v === undefined || v === null ? '' : String(v).trim());

function isTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function checkLength(clean) {
  const tooLong = Object.entries(clean).find(([k, v]) => typeof v === 'string' && FIELD_MAX[k] && v.length > FIELD_MAX[k]);
  if (tooLong) throw httpError(400, `org.${tooLong[0]} must be at most ${FIELD_MAX[tooLong[0]]} characters.`);
}

/** Validate org fields; `partial` allows omitting name (for updates). Returns only provided fields. */
export function validateOrg(org, { partial = false } = {}) {
  if (!org || typeof org !== 'object' || Array.isArray(org)) throw httpError(400, 'org must be an object.');
  const keys = ['name', 'type', 'emailDomain', 'address', 'phone', 'website', 'contactEmail', 'timezone', 'staffStudentScope'];
  const clean = Object.fromEntries(keys.filter((k) => org[k] !== undefined).map((k) => [k, str(org[k])]));
  if (!partial && !clean.name) throw httpError(400, 'An organization name is required.');
  if (clean.name === '') throw httpError(400, 'An organization name is required.');
  checkLength(clean);
  if (clean.type !== undefined && !ORG_TYPES.includes(clean.type)) throw httpError(400, `org.type must be one of ${ORG_TYPES.join(', ')}.`);
  if (clean.staffStudentScope !== undefined && !STAFF_STUDENT_SCOPES.includes(clean.staffStudentScope)) {
    throw httpError(400, `org.staffStudentScope must be one of ${STAFF_STUDENT_SCOPES.join(', ')}.`);
  }
  if (clean.contactEmail && !isEmail(clean.contactEmail)) throw httpError(400, 'org.contactEmail is not a valid email.');
  if (clean.timezone && !isTimeZone(clean.timezone)) throw httpError(400, 'org.timezone is not a valid IANA timezone.');
  if (clean.emailDomain) clean.emailDomain = clean.emailDomain.toLowerCase().replace(/^@/, '');
  return clean;
}

function guardianList(raw) {
  if (raw === undefined || raw === null || raw === '') return { emails: [] };
  const list = Array.isArray(raw) ? raw : String(raw).split(/[;,]/);
  const emails = [...new Set(list.map(normalizeEmail).filter(Boolean))];
  if (emails.length > IMPORT_LIMITS.GUARDIANS_MAX) return { error: `At most ${IMPORT_LIMITS.GUARDIANS_MAX} guardian emails.` };
  const bad = emails.find((e) => !isEmail(e));
  return bad ? { error: `Invalid guardian email: ${bad}` } : { emails };
}

/** @returns {{ person?: object, error?: string }} */
export function validatePerson(row, { allowAdmins = false } = {}) {
  if (!row || typeof row !== 'object') return { error: 'Row must be an object.' };
  const email = normalizeEmail(row.email);
  const role = str(row.role).toLowerCase();
  const name = str(row.name ?? row.displayName);
  if (!isEmail(email)) return { error: 'A valid email is required.' };
  if (!ORG_ROLES.includes(role)) return { error: `role must be one of ${ORG_ROLES.join(', ')}.` };
  if (role === 'admin' && !allowAdmins) return { error: 'Admin accounts cannot be created by an import (pass allowAdmins: true to allow).' };
  if (name.length > LIMITS.DISPLAY_NAME_MAX) return { error: `name must be at most ${LIMITS.DISPLAY_NAME_MAX} characters.` };
  const grade = str(row.grade ?? row.gradeLevel);
  const classroom = str(row.classroom);
  if (grade.length > FIELD_MAX.grade || classroom.length > FIELD_MAX.classroom) return { error: 'grade or classroom is too long.' };
  const guardians = guardianList(row.guardianEmails);
  if (guardians.error) return { error: guardians.error };
  return { person: { email, role, name: name || email.split('@')[0], grade, classroom, guardianEmails: guardians.emails } };
}

/** @returns {{ room?: object, error?: string }} */
export function validateClassroomRow(row) {
  if (!row || typeof row !== 'object') return { error: 'Row must be an object.' };
  const name = str(row.name);
  if (!name || name.length > FIELD_MAX.classroom) return { error: `Classroom name is required (max ${FIELD_MAX.classroom}).` };
  const gradeLevel = str(row.gradeLevel ?? row.grade);
  if (gradeLevel.length > FIELD_MAX.grade) return { error: 'gradeLevel is too long.' };
  const teacherEmail = row.teacherEmail ? normalizeEmail(row.teacherEmail) : '';
  if (teacherEmail && !isEmail(teacherEmail)) return { error: 'teacherEmail is not a valid email.' };
  return { room: { name, gradeLevel, teacherEmail } };
}

export function assertArray(v, name, max) {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw httpError(400, `${name} must be an array.`);
  if (v.length > max) throw httpError(400, `${name} may contain at most ${max} rows.`);
  return v;
}
