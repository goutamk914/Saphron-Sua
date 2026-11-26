import SafetyAlert, { ALERT_STATUSES } from '../models/SafetyAlert.js';
import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import { LIMITS, assertId, optionalText } from '../utils/validate.js';
import { encrypt, decrypt, AAD } from '../utils/crypto.js';
import { recordAudit, AUDIT_ACTIONS } from '../services/audit/index.js';
import { withSafePhoto } from '../utils/profile.js';
import { alertScopeFilter } from '../services/safetyScope.js';
import { analyzeMessage } from '../utils/safety/index.js';

const LIST_MAX = 200;
const STUDENT_FIELDS = 'displayName gradeLevel classroom photoURL';

function parseContext(alert) {
  try {
    const raw = decrypt(alert.context, alert.contextEncrypted, AAD.ALERT_CONTEXT);
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const shapeAlert = (a) => ({
  _id: String(a._id),
  status: a.status,
  severity: a.severity,
  score: a.score,
  escalate: a.escalate,
  categories: a.categories || [],
  summary: a.summary,
  excerpt: decrypt(a.excerpt, a.excerptEncrypted, AAD.ALERT_EXCERPT),
  student: withSafePhoto(a.student),
  subjectAdult: a.subjectAdult ? String(a.subjectAdult._id ?? a.subjectAdult) : null,
  conversation: String(a.conversation),
  message: String(a.message),
  notifiedCount: (a.notified || []).length,
  reviewedBy: a.reviewedBy || null,
  reviewedAt: a.reviewedAt || null,
  note: decrypt(a.note || '', a.noteEncrypted, AAD.ALERT_NOTE) || '',
  createdAt: a.createdAt,
});

async function loadScopedAlert(user, id) {
  const scope = await alertScopeFilter(user);
  const alert = await SafetyAlert.findOne({ $and: [scope, { _id: assertId(id, 'alert id') }] })
    .populate('student', STUDENT_FIELDS).populate('reviewedBy', 'displayName role').lean();
  if (!alert) throw httpError(404, 'Alert not found.');
  return alert;
}

// GET /api/safety/alerts?status=open
export const listAlerts = asyncHandler(async (req, res) => {
  const { status } = req.query;
  if (status !== undefined && status !== '' && !ALERT_STATUSES.includes(status)) throw httpError(400, 'Invalid status.');
  const scope = await alertScopeFilter(req.user);
  const filter = status ? { $and: [scope, { status }] } : scope;
  const alerts = await SafetyAlert.find(filter).sort({ createdAt: -1 }).limit(LIST_MAX)
    .populate('student', STUDENT_FIELDS).populate('reviewedBy', 'displayName role').lean();
  await recordAudit(req, {
    action: AUDIT_ACTIONS.SAFETY_ALERTS_LIST, targetType: 'SafetyAlert',
    studentIds: alerts.map((a) => a.student?._id ?? a.student), meta: { count: alerts.length, status: status || 'all' },
  });
  res.json({ alerts: alerts.map(shapeAlert) });
});

/**
 * Matched words are not stored; staff detail views recompute them from the decrypted
 * excerpt (older alerts that still carry `matches` keep theirs).
 */
function withMatches(shaped) {
  const analysis = analyzeMessage(shaped.excerpt, { senderRole: 'student' });
  const byId = new Map((analysis.categories || []).map((c) => [c.id, c.matches]));
  return { ...shaped, categories: shaped.categories.map((c) => ({ ...c, matches: c.matches ?? byId.get(c.id) ?? [] })) };
}

// GET /api/safety/alerts/:id
export const getAlert = asyncHandler(async (req, res) => {
  const alert = await loadScopedAlert(req.user, req.params.id);
  await recordAudit(req, { action: AUDIT_ACTIONS.SAFETY_ALERT_READ, targetType: 'SafetyAlert', targetId: alert._id, studentIds: [alert.student?._id] });
  res.json({ alert: withMatches(shapeAlert(alert)), context: parseContext(alert) });
});

// POST /api/safety/alerts/:id { status, note? }
export const updateAlert = asyncHandler(async (req, res) => {
  const { status } = req.body || {};
  if (!ALERT_STATUSES.includes(status)) throw httpError(400, `status must be one of ${ALERT_STATUSES.join(', ')}.`);
  const note = optionalText(req.body?.note, 'note', LIMITS.NOTE_MAX);
  const alert = await loadScopedAlert(req.user, req.params.id);
  const stored = note === undefined ? null : encrypt(note, AAD.ALERT_NOTE);
  await SafetyAlert.updateOne({ _id: alert._id }, {
    $set: { status, reviewedBy: req.user._id, reviewedAt: new Date(), ...(stored ? { note: stored.value, noteEncrypted: stored.encrypted } : {}) },
  });
  await recordAudit(req, { action: AUDIT_ACTIONS.SAFETY_ALERT_UPDATE, targetType: 'SafetyAlert', targetId: alert._id, studentIds: [alert.student?._id], meta: { status } });
  res.json({ alert: shapeAlert(await loadScopedAlert(req.user, alert._id)) });
});
