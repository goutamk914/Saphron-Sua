import User from '../../models/User.js';

const DEFAULT_PARENT_NAME = (email) => email.split('@')[0];

function updateFor(existing, p, schoolId) {
  const set = { displayName: p.name, school: schoolId };
  // Never downgrade an existing admin through an import.
  if (existing.role !== 'admin') set.role = p.role;
  if (p.grade) set.gradeLevel = p.grade;
  return set;
}

/**
 * Upsert validated people by email (rows must already be de-duplicated).
 * @param {{ row: number, person: object }[]} rows
 * @returns {Promise<{ byEmail: Map<string, object>, created: number, updated: number }>}
 */
export async function upsertPeople(rows, schoolId) {
  const existing = await User.find({ email: { $in: rows.map((r) => r.person.email) } }).lean();
  const known = new Map(existing.map((u) => [u.email, u]));
  const byEmail = new Map();
  let created = 0;
  for (const { person: p } of rows) {
    const prior = known.get(p.email);
    if (prior) {
      const set = updateFor(prior, p, schoolId);
      await User.updateOne({ _id: prior._id }, { $set: set });
      byEmail.set(p.email, { ...prior, ...set });
    } else {
      const doc = await User.create({ email: p.email, displayName: p.name, role: p.role, gradeLevel: p.grade || undefined, school: schoolId });
      byEmail.set(p.email, doc.toObject());
      created += 1;
    }
  }
  return { byEmail, created, updated: rows.length - created };
}

async function findOrCreateGuardian(email, byEmail, schoolId) {
  const cached = byEmail.get(email);
  if (cached) return { user: cached, created: false };
  const found = await User.findOne({ email }).lean();
  if (found) {
    byEmail.set(email, found);
    return { user: found, created: false };
  }
  const doc = await User.create({ email, displayName: DEFAULT_PARENT_NAME(email), role: 'parent', school: schoolId });
  const user = doc.toObject();
  byEmail.set(email, user);
  return { user, created: true };
}

export async function linkGuardian(studentId, parentId) {
  await Promise.all([
    User.updateOne({ _id: studentId }, { $addToSet: { guardians: parentId } }),
    User.updateOne({ _id: parentId }, { $addToSet: { children: studentId } }),
  ]);
}

/** Link guardianEmails on student rows (both directions). Unknown guardians become parent accounts. */
export async function linkGuardians(rows, byEmail, schoolId) {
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
      const { user, created: isNew } = await findOrCreateGuardian(email, byEmail, schoolId);
      created += isNew ? 1 : 0;
      if (user.role !== 'parent') errors.push({ row, message: `${email} is not a parent account.` });
      else await linkGuardian(student._id, user._id);
    }
  }
  return { created, errors };
}
