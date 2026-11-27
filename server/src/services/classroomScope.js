import Classroom from '../models/Classroom.js';
import { httpError } from '../utils/asyncHandler.js';
import { assertId } from '../utils/validate.js';
import { classroomIdsFor } from './channelService.js';
import { isOrgRole, MATCH_NOTHING, orgScope } from './tenancy.js';

// Classroom scoping for events, documents, surveys and rewards. A row with no classroom is
// school-wide; a row with a classroom is visible only to people in that classroom
// (teacher of it, student in it, parent of a student in it). Admins see everything.

/** { $or: [ { [field]: [] }, { [field]: role } ] } - empty audience = everyone. */
export const roleAudience = (field, role) => ({ $or: [{ [field]: { $size: 0 } }, { [field]: role }] });

/** Mongo filter for classroom-scoped rows a user may see. */
export async function classroomFilter(user, field = 'classroom') {
  if (!isOrgRole(user.role)) return { ...MATCH_NOTHING }; // general accounts never see org rows
  if (user.role === 'admin') return {};
  const ids = await classroomIdsFor(user);
  return { $or: [{ [field]: null }, { [field]: { $in: ids } }] };
}

/** Role audience + classroom scope (+ the creator always sees their own rows). */
export async function visibilityFilter(user, { rolesField = 'visibleToRoles', ownerField } = {}) {
  if (!isOrgRole(user.role)) return { ...MATCH_NOTHING };
  if (user.role === 'admin') return {};
  const scoped = { $and: [roleAudience(rolesField, user.role), await classroomFilter(user)] };
  return ownerField ? { $or: [{ [ownerField]: user._id }, scoped] } : scoped;
}

/**
 * Validate a classroom a teacher/admin wants to target. Teachers may only target their
 * own classrooms; admins any existing one. Returns the id string or undefined.
 */
export async function assertTargetClassroom(user, raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const id = assertId(raw, 'classroom');
  if (user.role === 'admin') {
    if (!(await Classroom.exists({ _id: id, ...orgScope(user.school) }))) throw httpError(400, 'Classroom not found.');
    return id;
  }
  if (!(await classroomIdsFor(user)).includes(id)) throw httpError(403, 'You can only target your own classrooms.');
  return id;
}
