import mongoose from 'mongoose';
import AccountReport, { REPORT_STATUSES } from '../../models/AccountReport.js';
import SafetyAlert, { ALERT_STATUSES } from '../../models/SafetyAlert.js';
import User from '../../models/User.js';
import { httpError } from '../../utils/asyncHandler.js';
import { assertId, optionalText } from '../../utils/validate.js';

// The owners' queue: reports filed by general accounts, and safety alerts raised on general
// accounts' messages (school: null). Never message text: safety items carry only the
// categories, severity and summary; the encrypted excerpt and context are not returned.

export const REPORT_KINDS = Object.freeze(['contact', 'safety']);
const QUEUE_MAX = 100;
const NOTE_MAX = 1000;
const PERSON_FIELDS = 'displayName email role';
const STATUSES = Object.freeze({ contact: REPORT_STATUSES, safety: ALERT_STATUSES });

const idStr = (x) => String(x?._id ?? x);
const person = (u) => (u ? { _id: idStr(u), displayName: u.displayName, email: u.email, role: u.role } : null);

function parseKind(raw, { required = false } = {}) {
  if (raw === undefined || raw === '') {
    if (required) throw httpError(400, `kind must be one of ${REPORT_KINDS.join(', ')}.`);
    return undefined;
  }
  if (!REPORT_KINDS.includes(raw)) throw httpError(400, `kind must be one of ${REPORT_KINDS.join(', ')}.`);
  return raw;
}

function parseStatus(kind, raw, { required = false } = {}) {
  if (raw === undefined || raw === '') {
    if (required) throw httpError(400, 'status is required.');
    return undefined;
  }
  const allowed = kind ? STATUSES[kind] : [...new Set([...REPORT_STATUSES, ...ALERT_STATUSES])];
  if (!allowed.includes(raw)) throw httpError(400, `status must be one of ${allowed.join(', ')}.`);
  return raw;
}

const shapeContactReport = (r) => ({
  _id: idStr(r), kind: 'contact', status: r.status, reason: r.reason, note: r.note || '',
  reporter: person(r.reporter), subject: person(r.subject), createdAt: r.createdAt, reviewedAt: r.reviewedAt || null,
});

const shapeSafety = (a) => ({
  _id: idStr(a), kind: 'safety', status: a.status, severity: a.severity, summary: a.summary,
  categories: (a.categories || []).map((c) => ({ id: c.id, label: c.label, severity: c.severity })),
  account: person(a.member), createdAt: a.createdAt, reviewedAt: a.reviewedAt || null,
});

async function contactReports(status) {
  const rows = await AccountReport.find(status ? { status } : {}).sort({ createdAt: -1 }).limit(QUEUE_MAX)
    .populate('reporter', PERSON_FIELDS).populate('subject', PERSON_FIELDS).lean();
  return rows.map(shapeContactReport);
}

/** Alerts filed with no school whose flagged account is a general account. */
async function memberAlerts(status, extraMatch = {}) {
  const rows = await SafetyAlert.aggregate([
    { $match: { school: null, ...(status ? { status } : {}), ...extraMatch } },
    { $sort: { createdAt: -1 } },
    { $lookup: { from: User.collection.name, localField: 'student', foreignField: '_id', as: 'member', pipeline: [{ $project: { displayName: 1, email: 1, role: 1 } }] } },
    { $unwind: '$member' },
    { $match: { 'member.role': 'member' } },
    { $limit: QUEUE_MAX },
    { $project: { excerpt: 0, context: 0, note: 0 } },
  ]);
  return rows;
}

/** GET /api/platform/reports?kind=&status= */
export async function listReports(query) {
  const kind = parseKind(query.kind);
  const status = parseStatus(kind, query.status);
  const [contact, safety] = await Promise.all([
    kind === 'safety' ? [] : contactReports(status),
    kind === 'contact' ? [] : memberAlerts(status).then((rows) => rows.map(shapeSafety)),
  ]);
  return [...contact, ...safety].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

/** PATCH /api/platform/reports/:id { kind, status, note? } */
export async function updateReport(req, rawId, body) {
  const id = assertId(rawId, 'report id');
  const kind = parseKind(body?.kind, { required: true });
  const status = parseStatus(kind, body?.status, { required: true });
  const note = optionalText(body?.note, 'note', NOTE_MAX);
  const review = { status, reviewedBy: req.user._id, reviewedAt: new Date() };
  if (kind === 'contact') {
    const updated = await AccountReport.findByIdAndUpdate(id, { $set: { ...review, ...(note !== undefined ? { note } : {}) } }, { new: true })
      .populate('reporter', PERSON_FIELDS).populate('subject', PERSON_FIELDS).lean();
    if (!updated) throw httpError(404, 'Report not found.');
    return shapeContactReport(updated);
  }
  const [alert] = await memberAlerts(undefined, { _id: new mongoose.Types.ObjectId(id) });
  if (!alert) throw httpError(404, 'Report not found.');
  await SafetyAlert.updateOne({ _id: alert._id }, { $set: review });
  return shapeSafety({ ...alert, ...review });
}
