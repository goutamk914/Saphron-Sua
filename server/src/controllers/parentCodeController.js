import { asyncHandler } from '../utils/asyncHandler.js';
import { assertId, toIdList } from '../utils/validate.js';
import { issueCodes, listStudentsForCodes, redeemCode, revokeCodes, ISSUE_MAX } from '../services/accounts/parentCodes.js';

// GET /api/parent-codes/students - students this staff member can issue codes for.
export const listStudents = asyncHandler(async (req, res) => {
  res.json({ students: await listStudentsForCodes(req.user) });
});

// POST /api/parent-codes { studentIds } - issue fresh codes (plaintext returned once).
export const issue = asyncHandler(async (req, res) => {
  const studentIds = toIdList(req.body?.studentIds, 'studentIds', ISSUE_MAX);
  res.status(201).json({ codes: await issueCodes(req, studentIds) });
});

// DELETE /api/parent-codes/students/:studentId - revoke outstanding codes.
export const revoke = asyncHandler(async (req, res) => {
  const revoked = await revokeCodes(req, assertId(req.params.studentId, 'student id'));
  res.json({ ok: true, revoked });
});

// POST /api/parent-codes/redeem { code } - parent (pending or active) links a child.
export const redeem = asyncHandler(async (req, res) => {
  const result = await redeemCode(req, req.body?.code);
  res.json({ ok: true, ...result });
});
