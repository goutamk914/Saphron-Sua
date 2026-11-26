import { escapeHtml } from '../utils/mailer.js';
import { appLink } from '../utils/notify.js';
import { env } from '../config/env.js';

// Builds the safety-alert email (text + HTML) for staff or parents.
// Parents only ever see their own child's messages: other participants' messages are
// replaced by a placeholder line without a name. Staff get the full context.
export const OTHER_PARTICIPANT_LINE = '[message from another participant]';

const formatTime = (d, timeZone) => {
  try {
    return new Date(d).toLocaleString('en-US', { timeZone, dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return new Date(d).toISOString();
  }
};

const idStr = (x) => (x == null ? '' : String(x._id ?? x));

const categoryLine = (c) => `${c.label || c.id} (${c.severity || 'n/a'})${c.reason ? ` - ${c.reason}` : ''}`;

export const alertLink = (alertId, audience) => appLink(audience === 'parent' ? '/family' : `/safety/${alertId}`);

/** One context line; for parents, anything not written by their child is redacted. */
function contextLine(m, { audience, studentId, timeZone }) {
  const when = `[${formatTime(m.createdAt, timeZone)}]`;
  if (audience === 'parent' && idStr(m.sender) !== studentId) return `${when} ${OTHER_PARTICIPANT_LINE}`;
  return `${when} ${m.sender?.displayName || 'Unknown'}: ${m.body}`;
}

function skippedLine(skipped, student) {
  if (!skipped) return '';
  const noun = skipped === 1 ? 'alert was' : 'alerts were';
  return `${skipped} more safety ${noun} raised for ${student.displayName} since the last email (not emailed, to limit volume). Review them in Saphron Sua.`;
}

function introFor(audience, student, alert) {
  if (alert.subjectAdult) {
    return audience === 'parent'
      ? `A message an adult sent to your child ${student.displayName} was flagged by Saphron Sua's safety checks.`
      : `A message an adult sent to ${student.displayName} was flagged by Saphron Sua's safety checks.`;
  }
  return audience === 'parent'
    ? `A message sent by your child ${student.displayName} was flagged by Saphron Sua's safety checks.`
    : `A message sent by ${student.displayName} was flagged by Saphron Sua's safety checks.`;
}

/** SAFETY_EMAIL_DETAIL=summary: category/severity + link only, no message text or context. */
function buildSummaryEmail({ alert, student, audience, link, subject, categories, extra }) {
  const intro = introFor(audience, student, alert);
  const text = [intro, `Severity: ${alert.severity}`, `Categories: ${categories.join('; ') || '(none)'}`, extra,
    `Review it in Saphron Sua: ${link}`].filter(Boolean).join('\n\n');
  const html = `<div style="font-family:system-ui,sans-serif;line-height:1.5"><p>${escapeHtml(intro)}</p>
<p><strong>Severity:</strong> ${escapeHtml(alert.severity)}</p><p><strong>Categories:</strong> ${escapeHtml(categories.join('; '))}</p>
${extra ? `<p><em>${escapeHtml(extra)}</em></p>` : ''}<p><a href="${escapeHtml(link)}">Review it in Saphron Sua</a></p></div>`;
  return { subject, text, html };
}

function renderHtml({ intro, alert, categories, flagged, ctxLines, extra, link }) {
  return `<div style="font-family:system-ui,sans-serif;line-height:1.5">
<p>${escapeHtml(intro)}</p>
<p><strong>Severity:</strong> ${escapeHtml(alert.severity)}</p>
<p><strong>Categories:</strong></p><ul>${categories.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}</ul>
<p><strong>Summary:</strong> ${escapeHtml(alert.summary || '-')}</p>
<p><strong>Flagged message:</strong></p><blockquote>${escapeHtml(flagged)}</blockquote>
<p><strong>Recent conversation:</strong></p><ul>${ctxLines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>
${extra ? `<p><em>${escapeHtml(extra)}</em></p>\n` : ''}<p><a href="${escapeHtml(link)}">Open in Saphron Sua</a></p></div>`;
}

/**
 * @param {object} p
 * @param {object} p.alert     { _id, severity, categories, summary }
 * @param {object} p.student   { _id, displayName }
 * @param {string} p.flagged   decrypted flagged message text (written by the student)
 * @param {object[]} p.context [{ sender: { _id, displayName, role }, body, createdAt }]
 * @param {'staff'|'parent'} p.audience
 * @param {number} [p.skipped] alerts not emailed since the last email (rate limit)
 */
export function buildSafetyEmail({ alert, student, flagged, context, audience, timeZone, skipped = 0, detail = env.safetyEmailDetail }) {
  const link = alertLink(alert._id, audience);
  const subject = alert.subjectAdult
    ? `Safety alert (${alert.severity}): message to ${student.displayName}`
    : `Safety alert (${alert.severity}): message from ${student.displayName}`;
  const categories = (alert.categories || []).map(categoryLine);
  const extra = skippedLine(skipped, student);
  if (detail === 'summary') return buildSummaryEmail({ alert, student, audience, link, subject, categories, extra });
  const ctxLines = context.map((m) => contextLine(m, { audience, studentId: idStr(student), timeZone }));
  const intro = introFor(audience, student, alert);

  const text = [
    intro,
    `Severity: ${alert.severity}`,
    `Categories:\n${categories.map((c) => `  - ${c}`).join('\n') || '  - (none)'}`,
    `Summary: ${alert.summary || '-'}`,
    `Flagged message:\n  "${flagged}"`,
    `Recent conversation:\n${ctxLines.map((l) => `  ${l}`).join('\n')}`,
    extra,
    `Review it here: ${link}`,
  ].filter(Boolean).join('\n\n');

  return { subject, text, html: renderHtml({ intro, alert, categories, flagged, ctxLines, extra, link }) };
}
