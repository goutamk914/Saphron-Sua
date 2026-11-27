import User, { ORG_ROLES, MEMBER_ROLE } from '../../models/User.js';
import { asyncHandler, httpError } from '../../utils/asyncHandler.js';
import { searchRegex } from '../../utils/validate.js';
import { safePhotoURL } from '../../utils/profile.js';
import { canDirectMessage, relationTo } from '../../utils/messagingPolicy.js';
import { schoolForRequest } from '../../services/orgContext.js';
import { disabledOf, POLICY_USER_FIELDS, policyContextFor } from '../../services/messaging/access.js';
import { teacherIdsForStudent } from '../../services/safetyService.js';
import { isMember, tenantUserFilter } from '../../services/tenancy.js';

const CANDIDATE_MAX = 1000;
const RESULT_MAX = 200;
const STUDENT_QUERY_MIN = 2;
const RELATION_ORDER = { child: 0, parent: 1, teacher: 2 };

// Narrow the DB query to roles the viewer could possibly message; the policy
// function below makes the exact decision.
function reachableFilter(me) {
  if (me.role === 'student') {
    return { $or: [{ role: { $in: ['student', 'teacher', 'admin'] } }, { _id: { $in: me.guardians || [] } }, { children: me._id }] };
  }
  if (me.role === 'parent') {
    return { $or: [{ role: { $in: ['teacher', 'admin'] } }, { _id: { $in: me.children || [] } }, { guardians: me._id }] };
  }
  return {};
}

/**
 * Candidates are always limited to the viewer's own tenant: their organization, or for a
 * general (member) account only their accepted contacts (never a directory of members).
 */
function buildQuery(me, q, role, contactIds) {
  const and = [{ _id: { $ne: me._id } }, { isActive: true }, tenantUserFilter(me), reachableFilter(me)];
  if (isMember(me)) and.push({ _id: { $in: contactIds || [] } });
  if (role) and.push({ role });
  const rx = searchRegex(q);
  // Names only: searching by email would let anyone probe who has an account.
  if (rx) and.push({ displayName: rx });
  return { $and: and };
}

const byRelationThenName = (a, b) => (RELATION_ORDER[a.relation] ?? 9) - (RELATION_ORDER[b.relation] ?? 9)
  || a.displayName.localeCompare(b.displayName);

// GET /api/messages/recipients?q=&role=
export const listRecipients = asyncHandler(async (req, res) => {
  const me = req.user;
  const { q, role } = req.query;
  if (q !== undefined && typeof q !== 'string') throw httpError(400, 'q must be a single value.');
  if (role !== undefined && typeof role !== 'string') throw httpError(400, 'Invalid role.');
  const roles = isMember(me) ? [MEMBER_ROLE] : ORG_ROLES;
  if (role !== undefined && role !== '' && !roles.includes(role)) throw httpError(400, 'Invalid role.');
  // Students must type at least 2 characters (no one-letter scraping of the student directory).
  if (me.role === 'student' && typeof q === 'string' && q.trim().length > 0 && q.trim().length < STUDENT_QUERY_MIN) {
    throw httpError(400, `Type at least ${STUDENT_QUERY_MIN} characters to search.`);
  }
  const school = await schoolForRequest(req);
  const scope = await policyContextFor(me, school);
  const [candidates, teacherIds] = await Promise.all([
    User.find(buildQuery(me, q, role || undefined, scope.contactIds)).select(POLICY_USER_FIELDS).sort({ displayName: 1 }).limit(CANDIDATE_MAX).lean(),
    me.role === 'student' ? teacherIdsForStudent(me) : [],
  ]);
  const myDisabled = disabledOf(me, school);
  const recipients = candidates
    .filter((u) => canDirectMessage(me, u, { ...scope, fromDisabled: myDisabled, toDisabled: disabledOf(u, school) }).allowed)
    .map((u) => {
      const relation = relationTo(me, u, { teacherIds });
      const base = { _id: String(u._id), displayName: u.displayName, role: u.role, gradeLevel: u.gradeLevel || '', photoURL: safePhotoURL(u.photoURL) };
      return relation ? { ...base, relation } : base;
    })
    .sort(byRelationThenName)
    .slice(0, RESULT_MAX);
  res.json({ recipients });
});
