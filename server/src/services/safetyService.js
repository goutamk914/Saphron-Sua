import SafetyAlert from '../models/SafetyAlert.js';
import Message from '../models/Message.js';
import Classroom from '../models/Classroom.js';
import User from '../models/User.js';
import { encrypt, decrypt, AAD } from '../utils/crypto.js';
import { notify } from '../utils/notify.js';
import { emitToUsers } from '../realtime/bus.js';
import { loadSchoolFor } from './orgContext.js';
import { buildSafetyEmail } from './safetyEmail.js';
import { SENDER_FIELDS } from './messaging/shape.js';
import { analyzeWithWindow, severityRank } from './safetyAnalysis.js';
import { planSafetyEmail } from './safetyEmailCap.js';
import { orgScope } from './tenancy.js';

const CONTEXT_SIZE = 5;
const LOW = 'low';
const DEDUPE_MS = 10 * 60 * 1000;

const idStr = (x) => String(x?._id ?? x);
const uniq = (ids) => [...new Set(ids.filter(Boolean).map(idStr))];

/** Teachers of every classroom the student is enrolled in (or assigned to). */
export async function teacherIdsForStudent(student) {
  const or = [{ students: student._id }];
  if (student.classroom) or.push({ _id: student.classroom });
  const rooms = await Classroom.find({ $or: or }).select('teacher').lean();
  return uniq(rooms.map((r) => r.teacher));
}

/** Active admins of exactly this organization; no school means nobody (never every admin). */
export async function adminIdsForSchool(schoolId) {
  if (!schoolId) return [];
  const admins = await User.find({ role: 'admin', isActive: true, ...orgScope(schoolId) }).select('_id').lean();
  return uniq(admins.map((a) => a._id));
}

export async function parentIdsForStudent(student) {
  const parents = await User.find({
    role: 'parent', isActive: true, _id: { $in: student.guardians || [] }, children: student._id,
  }).select('_id').lean();
  return uniq(parents.map((p) => p._id));
}

export async function loadContext(conversationId, upTo) {
  const msgs = await Message.find({ conversation: conversationId, createdAt: { $lte: upTo } })
    .sort({ createdAt: -1, _id: -1 }).limit(CONTEXT_SIZE).populate('sender', SENDER_FIELDS).lean();
  return msgs.reverse().map((m) => ({
    _id: idStr(m),
    sender: { _id: idStr(m.sender), displayName: m.sender?.displayName || 'Unknown', role: m.sender?.role },
    body: decrypt(m.body, m.encrypted, AAD.MESSAGE_BODY),
    createdAt: m.createdAt,
  }));
}

// Stored categories never include `matches` (words lifted from the message).
const cleanCategories = (cats) => (Array.isArray(cats) ? cats : []).map((c) => ({
  id: c.id, label: c.label, severity: c.severity, reason: c.reason,
}));

/** "Bullying, Profanity (medium)" - category labels + severity only, never message text. */
export function safeAlertSummary({ categories, severity }) {
  const labels = [...new Set((categories || []).map((c) => c.label || c.id).filter(Boolean))];
  return `${labels.join(', ') || 'Flagged message'} (${severity})`;
}

export const alertSummary = (alert, student) => ({
  _id: idStr(alert), status: alert.status, severity: alert.severity, summary: alert.summary,
  categories: (alert.categories || []).map((c) => ({ id: c.id, label: c.label, severity: c.severity })),
  student: { _id: idStr(student), displayName: student.displayName },
  conversation: idStr(alert.conversation), createdAt: alert.createdAt,
});

async function recipientsFor(student, isLow) {
  const teachers = await teacherIdsForStudent(student);
  if (isLow) return { staff: teachers, parents: [] };
  const [admins, parents] = await Promise.all([adminIdsForSchool(student.school), parentIdsForStudent(student)]);
  return { staff: uniq([...teachers, ...admins]), parents };
}

/**
 * Stored + pushed notification for a safety alert: generic, no student name or details
 * (lock screens, shared devices). Details live behind the authenticated alert/family views.
 */
export const safetyNotification = (alert) => ({
  type: 'safety', title: `Safety alert (${alert.severity})`, body: 'Open Saphron Sua to review.',
  refModel: 'SafetyAlert', refId: alert._id,
});

export async function notifyRecipients({ alert, student, body, context, school, staff, parents, plan }) {
  const base = safetyNotification(alert);
  const emailFor = (audience) => buildSafetyEmail({
    alert, student, flagged: body, context, audience, timeZone: school?.timezone, skipped: plan.skipped,
  });
  const mailOpts = (audience) => ({ school, forceEmail: plan.send, suppressEmail: !plan.send, email: plan.send ? emailFor(audience) : undefined });
  emitToUsers([...staff, ...parents], 'safety:alert', { alert: alertSummary(alert, student) });
  await Promise.all([
    ...staff.map((id) => notify(id, { ...base, link: `/safety/${idStr(alert)}` }, mailOpts('staff'))),
    ...parents.map((id) => notify(id, { ...base, link: '/family' }, mailOpts('parent'))),
  ]);
}

/** An open alert for the same student + conversation (+ same adult subject) in the last 10 minutes. */
export const findRecentOpenAlert = (student, convo, subjectAdult = null) => SafetyAlert.findOne({
  student: student._id, conversation: convo._id, status: 'open', subjectAdult: subjectAdult ? subjectAdult._id ?? subjectAdult : null,
  createdAt: { $gte: new Date(Date.now() - DEDUPE_MS) },
}).sort({ createdAt: -1 }).lean();

/**
 * A new flag folds into a recent open alert only when it is no more severe AND
 * raises no new category. A different kind of danger (e.g. a weapons threat
 * after a self-harm alert) must always produce its own alert and notifications.
 */
export function isDuplicateOf(recent, result) {
  if (!recent) return false;
  if (severityRank(result.severity) > severityRank(recent.severity)) return false;
  const known = new Set((recent.categories || []).map((c) => c.id ?? c));
  return result.categories.every((c) => known.has(c.id));
}

export async function refreshContext(alert, context) {
  const ctx = encrypt(JSON.stringify(context), AAD.ALERT_CONTEXT);
  await SafetyAlert.updateOne({ _id: alert._id }, { $set: { context: ctx.value, contextEncrypted: ctx.encrypted } });
  return alert;
}

export async function createAlert({ result, message, convo, student, body, school, context, staff, parents, plan, subjectAdult }) {
  const excerpt = encrypt(body, AAD.ALERT_EXCERPT);
  const ctx = encrypt(JSON.stringify(context), AAD.ALERT_CONTEXT);
  const alert = await SafetyAlert.create({
    school: school?._id, message: message._id, conversation: convo._id, student: student._id,
    ...(subjectAdult ? { subjectAdult: subjectAdult._id ?? subjectAdult } : {}),
    severity: result.severity, score: result.score || 0, escalate: Boolean(result.escalate),
    categories: cleanCategories(result.categories), summary: safeAlertSummary(result),
    excerpt: excerpt.value, excerptEncrypted: excerpt.encrypted, context: ctx.value, contextEncrypted: ctx.encrypted,
    notified: [...staff, ...parents], emailed: plan.send, emailSuppressed: plan.suppressed,
  });
  return alert.toObject();
}

/**
 * Post-send safety scan for a STUDENT message. Creates a SafetyAlert and notifies
 * teachers, school admins and the student's parents (low severity: teachers, in-app only).
 * Emails are capped per student per hour (services/safetyEmailCap.js).
 * The student is never notified. A second open alert for the same student and
 * conversation within 10 minutes is only created when severity increased;
 * otherwise the existing alert's context is refreshed.
 */
export async function scanStudentMessage({ message, convo, student, body }) {
  const result = await analyzeWithWindow(message, body);
  if (!result?.flagged) return null;
  const [context, recent] = await Promise.all([loadContext(convo._id, message.createdAt), findRecentOpenAlert(student, convo)]);
  if (isDuplicateOf(recent, result)) return refreshContext(recent, context);
  const isLow = result.severity === LOW;
  const [school, recipients, plan] = await Promise.all([loadSchoolFor(student), recipientsFor(student, isLow), planSafetyEmail(student, !isLow)]);
  const staff = recipients.staff.filter((id) => id !== idStr(student));
  const parents = recipients.parents.filter((id) => id !== idStr(student));
  const alert = await createAlert({ result, message, convo, student, body, school, context, staff, parents, plan });
  await notifyRecipients({ alert, student, body, context, school, staff, parents, plan });
  return alert;
}
