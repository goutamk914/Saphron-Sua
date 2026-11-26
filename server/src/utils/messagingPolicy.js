// Who may message whom (pure; server-authoritative). See docs/API_V2.md §1.
//
// | From \ To | student                  | parent             | teacher | admin |
// | student   | same org, unless restrict| own parents only   | yes     | yes   |
// | parent    | own children only        | no                 | yes     | yes   |
// | teacher   | yes                      | yes                | yes     | yes   |
// | admin     | yes                      | yes                | yes     | yes   |

export const RESTRICTION = Object.freeze({ DM_STUDENTS: 'dm.students', GROUPS_CREATE: 'groups.create' });

const STAFF = ['teacher', 'admin'];

const idOf = (x) => String(x?._id ?? x);
const has = (list, id) => (list || []).some((x) => idOf(x) === idOf(id));
const allow = () => ({ allowed: true, reason: '' });
const deny = (reason) => ({ allowed: false, reason });

/** Lenient org check: users without a school (legacy single-org data) match anyone. */
export function sameOrg(a, b) {
  if (!a?.school || !b?.school) return true;
  return idOf(a.school) === idOf(b.school);
}

// Both sides of the link must agree: unlinking either side (admin PATCH, guardian unlink)
// immediately ends the relationship.
export const isOwnParent = (student, parent) =>
  student?.role === 'student' && parent?.role === 'parent'
  && has(student.guardians, parent._id) && has(parent.children, student._id);

function studentToStudent(from, to, ctx) {
  if (!sameOrg(from, to)) return deny('Students may only message students in their own school.');
  const restricted = (ctx.fromDisabled || []).includes(RESTRICTION.DM_STUDENTS)
    || (ctx.toDisabled || []).includes(RESTRICTION.DM_STUDENTS);
  return restricted ? deny('Messaging other students is turned off for this account.') : allow();
}

const RULES = {
  student: {
    student: studentToStudent,
    parent: (from, to) => (isOwnParent(from, to) ? allow() : deny('Students may only message their own parents/guardians.')),
    teacher: allow,
    admin: allow,
  },
  parent: {
    student: (from, to) => (isOwnParent(to, from) ? allow() : deny('Parents may only message their own children.')),
    parent: () => deny('Parents may not message other parents directly.'),
    teacher: allow,
    admin: allow,
  },
};

/** Teacher -> student when the school limits teachers to their own classrooms (ctx.teacherStudentIds set). */
function staffToStudent(from, to, ctx) {
  if (from.role !== 'teacher' || to.role !== 'student' || !Array.isArray(ctx.teacherStudentIds)) return allow();
  return has(ctx.teacherStudentIds, to._id) ? allow() : deny('Teachers may only message students in their own classrooms.');
}

/**
 * @param {object} from  sender { _id, role, school, children, guardians, isActive }
 * @param {object} to    recipient (same shape)
 * @param {object} ctx   { fromDisabled?: string[], toDisabled?: string[], teacherStudentIds?: string[] }
 *   teacherStudentIds: when set (school policy "own classrooms"), a teacher may DM only these students.
 * @returns {{ allowed: boolean, reason: string }}
 */
export function canDirectMessage(from, to, ctx = {}) {
  if (!from || !to) return deny('Unknown user.');
  if (idOf(from) === idOf(to)) return deny('You cannot message yourself.');
  if (to.isActive === false || from.isActive === false) return deny('This account is not active.');
  if ((ctx.toDisabled || []).includes('messages')) return deny('Messaging is turned off for this account.');
  if (STAFF.includes(from.role)) return staffToStudent(from, to, ctx);
  const rule = RULES[from.role]?.[to.role];
  return rule ? rule(from, to, ctx) : deny(`A ${from.role} may not message a ${to.role}.`);
}

/**
 * Groups that contain students: every parent must be the parent of a student in
 * the group (no unrelated adults from other families), and students must be
 * allowed to talk to each other directly.
 */
export function checkGroupComposition(people, disabledById = {}) {
  const students = people.filter((p) => p.role === 'student');
  if (students.length === 0) return allow();
  const parents = people.filter((p) => p.role === 'parent');
  const strayParent = parents.find((p) => !students.some((s) => isOwnParent(s, p)));
  if (strayParent) return deny('A group with students may only include those students\' own parents/guardians.');
  for (const s of students) {
    const badPeer = students.find((o) => idOf(o) !== idOf(s)
      && !studentToStudent(s, o, { fromDisabled: disabledById[idOf(s)], toDisabled: disabledById[idOf(o)] }).allowed);
    if (badPeer) return deny('One of the students in this group may not message other students.');
  }
  return allow();
}

/**
 * Parents in a group with none of their own children among its students. Used after
 * a student leaves or is removed: those parents must leave too (otherwise they would
 * keep talking with other families' children).
 * @returns {string[]} ids of stranded parents
 */
export function strandedParents(people) {
  const students = people.filter((p) => p.role === 'student');
  return people
    .filter((p) => p.role === 'parent' && !students.some((s) => isOwnParent(s, p)))
    .map(idOf);
}

/**
 * A creator may make a group if they may DM every member, and the resulting
 * membership never puts a student with someone else's parent.
 * @param {object}   creator
 * @param {object[]} members      other members (excluding creator)
 * @param {object}   ctx          { creatorDisabled?: string[], disabledById?: { [id]: string[] } }
 */
export function canCreateGroup(creator, members, ctx = {}) {
  const creatorDisabled = ctx.creatorDisabled || [];
  const disabledById = { ...(ctx.disabledById || {}), [idOf(creator)]: creatorDisabled };
  if (creatorDisabled.includes(RESTRICTION.GROUPS_CREATE)) {
    return deny('Creating group chats is turned off for this account.');
  }
  return checkGroupMembers(creator, members, disabledById, { teacherStudentIds: ctx.teacherStudentIds });
}

/** Membership check shared by create and add-members. */
export function checkGroupMembers(actor, members, disabledById = {}, extra = {}) {
  if (!Array.isArray(members) || members.length === 0) return deny('A group needs at least one other member.');
  for (const m of members) {
    const res = canDirectMessage(actor, m, { ...extra, fromDisabled: disabledById[idOf(actor)], toDisabled: disabledById[idOf(m)] });
    if (!res.allowed) return deny(`${m.displayName || 'A member'}: ${res.reason}`);
  }
  return checkGroupComposition([actor, ...members], disabledById);
}

/** Relationship label for recipient lists. */
export function relationTo(viewer, other, { teacherIds = [] } = {}) {
  if (isOwnParent(viewer, other)) return 'parent';
  if (isOwnParent(other, viewer)) return 'child';
  if (other.role === 'teacher' && has(teacherIds, other._id)) return 'teacher';
  return undefined;
}
