import AuditLog from '../models/AuditLog.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { optionalQueryId, parseLimit, parseBefore, escapeRegExp } from '../utils/validate.js';
import { NON_ORG_AUDIT_PREFIXES } from '../services/audit/index.js';
import User, { ORG_ROLES } from '../models/User.js';
import { MATCH_NOTHING } from '../services/tenancy.js';

// Org admins never see rows about general accounts or the platform console.
const NON_ORG_ACTIONS = new RegExp(`^(${NON_ORG_AUDIT_PREFIXES.map(escapeRegExp).join('|')})`);

/**
 * Rows written by people of the admin's own organization: rows stamped with that school, plus
 * older unstamped rows whose actor is (now) an org account of that school. Never general
 * accounts' rows or another organization's.
 */
async function ownOrgRows(admin) {
  if (!admin.school) return { ...MATCH_NOTHING };
  const actors = await User.find({ school: admin.school, role: { $in: [...ORG_ROLES] } }).distinct('_id');
  return { $or: [{ school: admin.school }, { school: { $exists: false }, actor: { $in: actors } }] };
}

// GET /api/admin/audit?targetId=&actor=&before=&limit= (admin, newest first, paginated).
// targetId also matches rows that list the id in studentIds. Only the admin's own organization.
export const listAudit = asyncHandler(async (req, res) => {
  const targetId = optionalQueryId(req.query.targetId, 'targetId');
  const actor = optionalQueryId(req.query.actor, 'actor');
  const before = parseBefore(req.query.before);
  const limit = parseLimit(req.query.limit);
  const filter = {
    $and: [await ownOrgRows(req.user), ...(targetId ? [{ $or: [{ targetId }, { studentIds: targetId }] }] : [])],
    action: { $not: NON_ORG_ACTIONS },
    ...(actor ? { actor } : {}),
    ...(before ? { at: { $lt: before } } : {}),
  };
  const rows = await AuditLog.find(filter).sort({ at: -1, _id: -1 }).limit(limit + 1)
    .populate('actor', 'displayName role').lean();
  const page = rows.slice(0, limit);
  res.json({ entries: page, hasMore: rows.length > limit, nextBefore: page.length ? page.at(-1).at : null });
});
