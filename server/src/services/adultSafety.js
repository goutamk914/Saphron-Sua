import User from '../models/User.js';
import { analyzeMessage, SEVERITY_ORDER } from '../utils/safety/index.js';
import { loadSchoolFor } from './orgContext.js';
import { planSafetyEmail } from './safetyEmailCap.js';
import {
  adminIdsForSchool, parentIdsForStudent, loadContext, findRecentOpenAlert, isDuplicateOf, refreshContext,
  createAlert, notifyRecipients,
} from './safetyService.js';

// Adult -> student messages (teachers, parents, admins writing in a DM/group that includes
// a student) are scanned for the categories that matter for child protection. Alerts go
// to school admins and the student's parents - never to the adult who wrote the message
// (they also cannot see the alert: services/safetyScope.js). Adult profanity is ignored.
export const ADULT_CATEGORIES = Object.freeze(['grooming', 'sexual', 'self_harm', 'violence', 'weapons', 'drugs', 'hate_speech']);
const MIN_RANK = SEVERITY_ORDER.indexOf('medium');
const rank = (s) => SEVERITY_ORDER.indexOf(s);
const idStr = (x) => String(x?._id ?? x);

/** Keep only child-protection categories at medium or above (pure; exported for tests). */
export function adultConcerns(result) {
  if (!result?.flagged) return null;
  const categories = result.categories.filter((c) => ADULT_CATEGORIES.includes(c.id) && rank(c.severity) >= MIN_RANK);
  if (!categories.length) return null;
  const severity = categories.reduce((max, c) => (rank(c.severity) > rank(max) ? c.severity : max), 'medium');
  return { ...result, categories, severity, escalate: rank(severity) >= rank('high') };
}

async function alertForStudent({ concern, message, convo, sender, student, body, context }) {
  const recent = await findRecentOpenAlert(student, convo, sender);
  if (isDuplicateOf(recent, concern)) return refreshContext(recent, context);
  const [school, admins, parents, plan] = await Promise.all([
    loadSchoolFor(student), adminIdsForSchool(student.school), parentIdsForStudent(student), planSafetyEmail(student, true),
  ]);
  const notMe = (id) => id !== idStr(sender) && id !== idStr(student);
  const staff = admins.filter(notMe);
  const family = parents.filter(notMe);
  const alert = await createAlert({ result: concern, message, convo, student, body, school, context, staff, parents: family, plan, subjectAdult: sender });
  await notifyRecipients({ alert, student, body, context, school, staff, parents: family, plan });
  return alert;
}

/**
 * Post-send scan of an ADULT's message in a conversation with students.
 * @returns {Promise<object[]>} alerts created or refreshed (one per student in the conversation)
 */
export async function scanAdultMessage({ message, convo, sender, body }) {
  const concern = adultConcerns(analyzeMessage(body, { senderRole: sender.role }));
  if (!concern) return [];
  const ids = (convo.participants || []).map(idStr).filter((id) => id !== idStr(sender));
  const students = await User.find({ _id: { $in: ids }, role: 'student' }).select('displayName school classroom guardians').lean();
  if (!students.length) return [];
  const context = await loadContext(convo._id, message.createdAt);
  const out = [];
  for (const student of students) out.push(await alertForStudent({ concern, message, convo, sender, student, body, context }));
  return out;
}
