// v1 compatibility shims: moderation queue (now backed by SafetyAlerts) and
// class broadcast (now posts into the classroom's `class` channel).
import SafetyAlert from '../../models/SafetyAlert.js';
import Message from '../../models/Message.js';
import Classroom from '../../models/Classroom.js';
import { asyncHandler, httpError } from '../../utils/asyncHandler.js';
import { LIMITS, assertId, requireText, optionalText, sameId } from '../../utils/validate.js';
import { decrypt } from '../../utils/crypto.js';
import { alertScopeFilter } from '../../services/safetyScope.js';
import { ensureClassChannel, resolveAudienceIds } from '../../services/channelService.js';
import { sendMessage } from '../../services/messaging/send.js';
import { shapeMessage, SENDER_FIELDS } from '../../services/messaging/shape.js';

const QUEUE_MAX = 200;
const DECISIONS = ['approve', 'reject'];
const SUBJECT_MAX = 120;

const legacyItem = (a) => ({
  _id: String(a.message),
  alertId: String(a._id),
  body: decrypt(a.excerpt, a.excerptEncrypted),
  sender: a.student,
  conversation: { _id: String(a.conversation) },
  moderationStatus: 'flagged',
  flaggedTerms: (a.categories || []).map((c) => c.label || c.id),
  severity: a.severity,
  createdAt: a.createdAt,
});

// GET /api/messages/moderation (teacher/admin)
export const listModeration = asyncHandler(async (req, res) => {
  const scope = await alertScopeFilter(req.user);
  const alerts = await SafetyAlert.find({ $and: [scope, { status: 'open' }] }).sort({ createdAt: 1 }).limit(QUEUE_MAX)
    .populate('student', 'displayName gradeLevel photoURL').lean();
  res.json({ items: alerts.map(legacyItem) });
});

// POST /api/messages/moderation/:id { decision } — acknowledgement only; messages are already delivered.
export const moderateMessage = asyncHandler(async (req, res) => {
  const id = assertId(req.params.id, 'id');
  const { decision } = req.body || {};
  if (!DECISIONS.includes(decision)) throw httpError(400, 'decision must be approve or reject.');
  const scope = await alertScopeFilter(req.user);
  const alert = await SafetyAlert.findOne({ $and: [scope, { $or: [{ _id: id }, { message: id }] }] });
  const message = await Message.findById(alert?.message || id).populate('sender', SENDER_FIELDS).lean();
  if (!alert && !message) throw httpError(404, 'Message not found.');
  if (alert && alert.status === 'open') {
    await SafetyAlert.updateOne({ _id: alert._id }, {
      $set: { status: 'reviewed', reviewedBy: req.user._id, reviewedAt: new Date(), note: `Acknowledged via legacy moderation queue (${decision}).` },
    });
  }
  res.json({ ok: true, ...(message ? { message: shapeMessage(message) } : {}) });
});

// POST /api/messages/broadcast { classroomId, subject?, body } (teacher/admin)
export const broadcast = asyncHandler(async (req, res) => {
  const me = req.user;
  const classroomId = assertId(req.body?.classroomId, 'classroomId');
  const text = requireText(req.body?.body, 'body', LIMITS.MESSAGE_BODY_MAX);
  const subject = optionalText(req.body?.subject, 'subject', SUBJECT_MAX);
  const classroom = await Classroom.findById(classroomId).lean();
  if (!classroom) throw httpError(404, 'Classroom not found.');
  if (me.role !== 'admin' && !sameId(classroom.teacher, me._id)) throw httpError(403, 'You can only post to your own classroom.');
  const { channel } = await ensureClassChannel(classroom);
  const body = subject ? `${subject}\n\n${text}`.slice(0, LIMITS.MESSAGE_BODY_MAX) : text;
  const audienceIds = await resolveAudienceIds(channel);
  const message = await sendMessage({ sender: me, convo: channel, body, audienceIds });
  res.status(201).json({ conversationId: String(channel._id), message });
});
