import AuditLog from '../../models/AuditLog.js';
import { ipHash } from '../../utils/crypto.js';

export const AUDIT_ACTIONS = Object.freeze({
  ADMIN_CONVERSATION_READ: 'admin.conversation.read',
  FAMILY_CONVERSATIONS_LIST: 'family.conversations.list',
  FAMILY_CONVERSATION_READ: 'family.conversation.read',
  FAMILY_CONTROLS_UPDATE: 'family.controls.update',
  SAFETY_ALERTS_LIST: 'safety.alerts.list',
  SAFETY_ALERT_READ: 'safety.alert.read',
  SAFETY_ALERT_UPDATE: 'safety.alert.update',
  USER_CREATE: 'user.create',
  USER_UPDATE: 'user.update',
  USER_ROLE_CHANGE: 'user.role.change',
  USER_DEACTIVATE: 'user.deactivate',
  USER_APPROVE: 'user.approve',
  GUARDIAN_LINK: 'user.guardian.link',
  GUARDIAN_UNLINK: 'user.guardian.unlink',
  DELETION_REQUEST: 'user.deletion.request',
  DELETION_DECISION: 'user.deletion.decision',
  ONBOARDING: 'roster.onboarding',
  ROSTER_IMPORT: 'roster.import',
  POLICY_UPDATE: 'policy.update',
  SCHOOL_UPDATE: 'school.update',
  DOCUMENT_DOWNLOAD: 'document.download',
  CHANNEL_DELETE: 'channel.delete',
  MODERATION_ACK: 'moderation.ack',
  PARENT_CODE_ISSUE: 'parent_code.issue',
  PARENT_CODE_REVOKE: 'parent_code.revoke',
  PARENT_CODE_REDEEM: 'parent_code.redeem',
  ACCOUNT_AGE_CONFIRMED: 'account.age.confirmed',
  ACCOUNT_AGE_REFUSED: 'account.age.refused',
  CONTACT_REQUEST: 'contact.request',
  CONTACT_ACCEPT: 'contact.accept',
  CONTACT_DECLINE: 'contact.decline',
  CONTACT_REMOVE: 'contact.remove',
  CONTACT_BLOCK: 'contact.block',
  CONTACT_REPORT: 'contact.report',
  PLATFORM_OWNER_GRANT: 'platform.owner.grant',
  PLATFORM_OWNER_REVOKE: 'platform.owner.revoke',
  PLATFORM_USERS_LIST: 'platform.users.list',
  PLATFORM_USER_READ: 'platform.user.read',
  PLATFORM_USER_DEACTIVATE: 'platform.user.deactivate',
  PLATFORM_USER_REACTIVATE: 'platform.user.reactivate',
  PLATFORM_ORGS_LIST: 'platform.orgs.list',
  PLATFORM_REPORTS_LIST: 'platform.reports.list',
  PLATFORM_REPORT_UPDATE: 'platform.report.update',
  PLATFORM_DELETIONS_LIST: 'platform.deletions.list',
  PLATFORM_DELETION_DECISION: 'platform.deletion.decision',
});

// Rows about general accounts and the platform console. Organization admins never see them
// in their audit log (controllers/auditController.js).
export const NON_ORG_AUDIT_PREFIXES = Object.freeze(['platform.', 'contact.', 'account.']);

const META_MAX_KEYS = 12;
const REASON_MAX = 200;
const idOf = (x) => (x == null ? undefined : String(x._id ?? x));

/** Keep only small scalar meta values (numbers, booleans, short strings). */
function smallMeta(meta) {
  if (!meta || typeof meta !== 'object') return undefined;
  const entries = Object.entries(meta)
    .filter(([, v]) => ['number', 'boolean'].includes(typeof v) || (typeof v === 'string' && v.length <= 64))
    .slice(0, META_MAX_KEYS);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/**
 * Append one audit row (awaited: a failed write fails the request, so access is never silent).
 * @param {object} req  Express request (actor, ip, request id) or { user, ip, id }
 * @param {{ action: string, targetType?: string, targetId?: any, studentIds?: any[], reason?: string, meta?: object }} entry
 */
export async function recordAudit(req, { action, targetType = '', targetId, studentIds = [], reason = '', meta } = {}) {
  return AuditLog.create({
    actor: idOf(req?.user),
    role: req?.user?.role || '',
    school: req?.user?.role === 'member' ? null : idOf(req?.user?.school) ?? null,
    action,
    targetType,
    targetId: idOf(targetId),
    studentIds: [...new Set((studentIds || []).filter(Boolean).map(idOf))],
    ipHash: req?.ip ? ipHash(req.ip) : '',
    requestId: req?.id || '',
    reason: String(reason || '').slice(0, REASON_MAX),
    meta: smallMeta(meta),
  });
}
