import SafetyAlert from '../models/SafetyAlert.js';
import { encrypt, AAD } from '../utils/crypto.js';
import { notify, appLink } from '../utils/notify.js';
import { emitToUsers } from '../realtime/bus.js';
import { analyzeWithWindow } from './safetyAnalysis.js';
import { planSafetyEmail } from './safetyEmailCap.js';
import { loadContext, findRecentOpenAlert, isDuplicateOf, refreshContext, safeAlertSummary } from './safetyService.js';
import { ownerIds } from './platform/owners.js';

// General (member) accounts have no school, so a flagged member message is filed with
// school: null and routed to the platform owners only (in-app + email). Organization admins
// never see these alerts (services/safetyScope.js). Owners never see message contents: the
// in-app notification, the email and the platform reports list carry only the categories
// and severity. The flagged excerpt is still stored encrypted, like every alert.

const LOW = 'low';
export const OWNER_REPORTS_LINK = '/platform/reports';

const idStr = (x) => String(x?._id ?? x);
const cleanCategories = (cats) => (Array.isArray(cats) ? cats : []).map((c) => ({ id: c.id, label: c.label, severity: c.severity, reason: c.reason }));

/** Summary-only safety email for an owner (no message text, no context). Pure; exported for tests. */
export function ownerSafetyEmail(alert, member) {
  const subject = `Safety alert (${alert.severity}): general account ${member.displayName}`;
  const text = [
    `A message written by the general account ${member.displayName} was flagged by Saphron Sua's safety checks.`,
    `Categories: ${alert.summary}`,
    `Review it in the platform console: ${appLink(OWNER_REPORTS_LINK)}`,
  ].join('\n\n');
  return { subject, text };
}

async function createMemberAlert({ result, message, convo, member, body, context, owners, plan }) {
  const excerpt = encrypt(body, AAD.ALERT_EXCERPT);
  const ctx = encrypt(JSON.stringify(context), AAD.ALERT_CONTEXT);
  const alert = await SafetyAlert.create({
    school: null, message: message._id, conversation: convo._id, student: member._id,
    severity: result.severity, score: result.score || 0, escalate: Boolean(result.escalate),
    categories: cleanCategories(result.categories), summary: safeAlertSummary(result),
    excerpt: excerpt.value, excerptEncrypted: excerpt.encrypted, context: ctx.value, contextEncrypted: ctx.encrypted,
    notified: owners, emailed: plan.send, emailSuppressed: plan.suppressed,
  });
  return alert.toObject();
}

async function notifyOwners(alert, member, owners, plan) {
  const payload = {
    type: 'safety', title: `Safety alert (${alert.severity})`, body: 'A general account message was flagged. Open the platform console to review.',
    link: OWNER_REPORTS_LINK, refModel: 'SafetyAlert', refId: alert._id,
  };
  emitToUsers(owners, 'safety:alert', { alert: { _id: idStr(alert), severity: alert.severity, summary: alert.summary, school: null } });
  const opts = { school: null, forceEmail: plan.send, suppressEmail: !plan.send, email: plan.send ? ownerSafetyEmail(alert, member) : undefined };
  await Promise.all(owners.map((id) => notify(id, payload, opts)));
}

/**
 * Post-send safety scan of a member's message (DM or group among members). Low severity
 * (e.g. profanity between adults) is ignored. Same dedupe as student alerts.
 * @returns {Promise<object|null>} the alert created or refreshed
 */
export async function scanMemberMessage({ message, convo, sender, body }) {
  const result = await analyzeWithWindow(message, body);
  if (!result?.flagged || result.severity === LOW) return null;
  const [context, recent] = await Promise.all([loadContext(convo._id, message.createdAt), findRecentOpenAlert(sender, convo)]);
  if (isDuplicateOf(recent, result)) return refreshContext(recent, context);
  const [owners, plan] = await Promise.all([ownerIds(), planSafetyEmail(sender, true)]);
  const notified = owners.filter((id) => id !== idStr(sender));
  const alert = await createMemberAlert({ result, message, convo, member: sender, body, context, owners: notified, plan });
  await notifyOwners(alert, sender, notified, plan);
  return alert;
}
