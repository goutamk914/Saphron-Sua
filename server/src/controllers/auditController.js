import AuditLog from '../models/AuditLog.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { optionalQueryId, parseLimit, parseBefore } from '../utils/validate.js';

// GET /api/admin/audit?targetId=&actor=&before=&limit= (admin, newest first, paginated).
// targetId also matches rows that list the id in studentIds.
export const listAudit = asyncHandler(async (req, res) => {
  const targetId = optionalQueryId(req.query.targetId, 'targetId');
  const actor = optionalQueryId(req.query.actor, 'actor');
  const before = parseBefore(req.query.before);
  const limit = parseLimit(req.query.limit);
  const filter = {
    ...(targetId ? { $or: [{ targetId }, { studentIds: targetId }] } : {}),
    ...(actor ? { actor } : {}),
    ...(before ? { at: { $lt: before } } : {}),
  };
  const rows = await AuditLog.find(filter).sort({ at: -1, _id: -1 }).limit(limit + 1)
    .populate('actor', 'displayName role').lean();
  const page = rows.slice(0, limit);
  res.json({ entries: page, hasMore: rows.length > limit, nextBefore: page.length ? page.at(-1).at : null });
});
