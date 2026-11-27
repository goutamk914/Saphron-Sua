import Classroom from '../models/Classroom.js';
import { httpError } from '../utils/asyncHandler.js';
import { assertId } from '../utils/validate.js';
import { orgScope } from './tenancy.js';

// The one place that turns a client-supplied classroom id into a classroom: always scoped
// to the caller's own organization, so an id from another org reads as "not found".

/**
 * @param {{ school?: unknown }} user the caller (their school is the scope)
 * @param {unknown} rawId classroom id from the request
 * @returns {Promise<object>} the lean classroom; 404 when it is not in the caller's org
 */
export async function loadOrgClassroom(user, rawId, name = 'classroom') {
  const room = await Classroom.findOne({ _id: assertId(rawId, name), ...orgScope(user.school) }).lean();
  if (!room) throw httpError(404, 'Classroom not found.');
  return room;
}

/** 404 unless every id is a classroom of the caller's organization. Returns the ids. */
export async function assertOrgClassrooms(user, ids, name = 'classrooms') {
  if (!ids?.length) return ids;
  const n = await Classroom.countDocuments({ _id: { $in: ids }, ...orgScope(user.school) });
  if (n !== new Set(ids.map(String)).size) throw httpError(404, `One or more ${name} were not found.`);
  return ids;
}
