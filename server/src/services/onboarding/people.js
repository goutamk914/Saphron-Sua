import User from '../../models/User.js';
import { addGuardianLinks } from '../accounts/guardianLinks.js';
import { isMember, sameSchool } from '../tenancy.js';

const DEFAULT_PARENT_NAME = (email) => email.split('@')[0];

// Internal reasons (logged server-side only) and the one generic row message admins see, so an
// import never reveals whether an email is a general account or belongs to another organization.
export const IMPORT_REFUSALS = Object.freeze({ MEMBER: 'member', OTHER_ORG: 'other_org' });
export const IMPORT_REFUSAL_MESSAGE = "This email can't be added to your school.";

/**
 * Why an existing account may not be imported into this school ('member' | 'other_org'), or null.
 * An import never takes over a general account or another organization's account (pure).
 */
export function importRefusal(existing, schoolId) {
  if (!existing) return null;
  if (isMember(existing)) return IMPORT_REFUSALS.MEMBER;
  if (existing.school && !sameSchool(existing.school, schoolId)) return IMPORT_REFUSALS.OTHER_ORG;
  return null;
}

/** Log the real reason (no email) and return the generic row message. */
function refusalMessage(reason, row) {
  console.warn(`[import] row ${row} refused: existing ${reason} account`);
  return IMPORT_REFUSAL_MESSAGE;
}

function updateFor(existing, p, schoolId) {
  const set = { displayName: p.name, school: schoolId };
  // Never downgrade an existing admin through an import.
  if (existing.role !== 'admin') set.role = p.role;
  if (p.grade) set.gradeLevel = p.grade;
  return set;
}

/**
 * Upsert validated people by email in one bulk write (rows must already be de-duplicated).
 * Rows whose email belongs to a general account or another organization are refused (row errors).
 * @param {{ row: number, person: object }[]} rows
 * @returns {Promise<{ byEmail: Map<string, object>, created: number, updated: number, errors: {row, message}[] }>}
 */
export async function upsertPeople(rows, schoolId) {
  const emails = rows.map((r) => r.person.email);
  const existing = await User.find({ email: { $in: emails } }).lean();
  const known = new Map(existing.map((u) => [u.email, u]));
  const refusedRows = rows
    .map((r) => ({ ...r, reason: importRefusal(known.get(r.person.email), schoolId) }))
    .filter((r) => r.reason);
  const errors = refusedRows.map(({ row, reason }) => ({ row, message: refusalMessage(reason, row) }));
  const refused = new Set(refusedRows.map((r) => r.person.email));
  const accepted = rows.filter((r) => !refused.has(r.person.email));
  const ops = accepted.map(({ person: p }) => (known.has(p.email)
    ? { updateOne: { filter: { _id: known.get(p.email)._id }, update: { $set: updateFor(known.get(p.email), p, schoolId) } } }
    : { insertOne: { document: { email: p.email, displayName: p.name, role: p.role, gradeLevel: p.grade || undefined, school: schoolId } } }));
  if (ops.length) await User.bulkWrite(ops, { ordered: false });
  const after = await User.find({ email: { $in: accepted.map((r) => r.person.email) } }).lean();
  const updated = accepted.filter((r) => known.has(r.person.email)).length;
  return { byEmail: new Map(after.map((u) => [u.email, u])), created: accepted.length - updated, updated, errors };
}

async function findOrCreateGuardian(email, byEmail, schoolId, row) {
  const cached = byEmail.get(email);
  if (cached) return { user: cached, created: false };
  const found = await User.findOne({ email }).lean();
  if (found) {
    const reason = importRefusal(found, schoolId);
    if (reason) return { user: found, created: false, refusal: refusalMessage(reason, row) };
    byEmail.set(email, found);
    return { user: found, created: false };
  }
  const doc = await User.create({ email, displayName: DEFAULT_PARENT_NAME(email), role: 'parent', school: schoolId });
  const user = doc.toObject();
  byEmail.set(email, user);
  return { user, created: true };
}

/** Link guardianEmails on student rows (both directions). Unknown guardians become parent accounts. */
export async function linkGuardians(rows, byEmail, schoolId, ctx = {}) {
  const errors = [];
  let created = 0;
  for (const { row, person: p } of rows) {
    const student = byEmail.get(p.email);
    if (!p.guardianEmails.length || !student) continue;
    if (student.role !== 'student') {
      errors.push({ row, message: 'guardianEmails are only allowed on student rows.' });
      continue;
    }
    for (const email of p.guardianEmails) {
      const { user, created: isNew, refusal } = await findOrCreateGuardian(email, byEmail, schoolId, row);
      created += isNew ? 1 : 0;
      if (refusal) errors.push({ row, message: `${email}: ${refusal}` });
      else if (user.role !== 'parent') errors.push({ row, message: `${email} is not a parent account.` });
      else await addGuardianLinks({ ...ctx, source: 'import', reason: ctx.reason || 'roster import' }, student._id, [user._id]);
    }
  }
  return { created, errors };
}
