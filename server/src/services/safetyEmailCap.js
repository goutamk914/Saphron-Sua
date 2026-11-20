import SafetyAlert from '../models/SafetyAlert.js';

// At most 5 safety-alert emails per student per rolling hour. Alerts and in-app
// notifications beyond the cap are still created; the next email that goes out
// mentions how many alerts were not emailed.
export const EMAIL_CAP_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;

/**
 * @param {{ _id: unknown }} student
 * @param {boolean} wantsEmail false for low severity (never emailed)
 * @returns {Promise<{ send: boolean, suppressed: boolean, skipped: number }>}
 *   skipped = alerts not emailed since this student's last emailed alert
 */
export async function planSafetyEmail(student, wantsEmail, { now = Date.now() } = {}) {
  if (!wantsEmail) return { send: false, suppressed: false, skipped: 0 };
  const since = new Date(now - HOUR_MS);
  const sent = await SafetyAlert.countDocuments({ student: student._id, emailed: true, createdAt: { $gte: since } });
  if (sent >= EMAIL_CAP_PER_HOUR) return { send: false, suppressed: true, skipped: 0 };
  const last = await SafetyAlert.findOne({ student: student._id, emailed: true }).sort({ createdAt: -1 }).select('createdAt').lean();
  const skipped = await SafetyAlert.countDocuments({
    student: student._id, emailSuppressed: true, ...(last ? { createdAt: { $gt: last.createdAt } } : {}),
  });
  return { send: true, suppressed: false, skipped };
}
