import Conversation from '../models/Conversation.js';
import User from '../models/User.js';
import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import { assertId, idIn, parseLimit, parseBefore } from '../utils/validate.js';
import { sanitizeControls, parentControlsFor } from '../utils/settings.js';
import { safePhotoURL } from '../utils/profile.js';
import { emitToUsers } from '../realtime/bus.js';
import { shapeConversation, PARTICIPANT_FIELDS } from '../services/messaging/shape.js';
import { findConversation, CHAT_TYPES } from '../services/messaging/access.js';
import { fetchHistory } from '../services/messaging/history.js';
import { recordAudit, AUDIT_ACTIONS } from '../services/audit/index.js';
import { activeHold } from '../services/accounts/guardianLinks.js';

const CHILD_FIELDS = 'displayName gradeLevel classroom role guardians parentControls photoURL';
const LIST_MAX = 200;

const controlsOf = (child) => parentControlsFor({ role: 'student', parentControls: child.parentControls });

/**
 * The child must be linked on BOTH sides (parent.children and child.guardians), be a
 * student, and the link must not be inside its new-guardian hold window.
 */
async function loadOwnChild(parent, childId) {
  const id = assertId(childId, 'childId');
  if (!idIn(parent.children, id)) throw httpError(403, 'This child is not linked to your account.');
  const child = await User.findOne({ _id: id, role: 'student', guardians: parent._id }).select(CHILD_FIELDS).lean();
  if (!child) throw httpError(403, 'This child is not linked to your account.');
  const hold = activeHold(parent, id);
  if (hold) throw httpError(403, 'This new guardian link is being confirmed with the school. Family view opens soon.', { holdUntil: hold.until });
  return child;
}

// GET /api/family/children
export const listChildren = asyncHandler(async (req, res) => {
  const kids = await User.find({ _id: { $in: req.user.children || [] }, role: 'student', guardians: req.user._id }).select(CHILD_FIELDS)
    .populate('classroom', 'name gradeLevel').lean();
  const counts = await Promise.all(kids.map((k) => Conversation.countDocuments({ participants: k._id, type: { $in: CHAT_TYPES } })));
  const children = kids.map((k, i) => ({
    _id: String(k._id), displayName: k.displayName, gradeLevel: k.gradeLevel || '', photoURL: safePhotoURL(k.photoURL),
    classroom: k.classroom || null, conversationCount: counts[i], controls: controlsOf(k),
    ...(activeHold(req.user, k._id) ? { pendingUntil: activeHold(req.user, k._id).until } : {}),
  }));
  res.json({ children });
});

// GET /api/family/children/:childId/conversations (read-only)
export const listChildConversations = asyncHandler(async (req, res) => {
  const child = await loadOwnChild(req.user, req.params.childId);
  const convos = await Conversation.find({ participants: child._id, type: { $in: CHAT_TYPES } })
    .sort({ lastMessageAt: -1 }).limit(LIST_MAX).populate('participants', PARTICIPANT_FIELDS).lean();
  await recordAudit(req, { action: AUDIT_ACTIONS.FAMILY_CONVERSATIONS_LIST, targetType: 'User', targetId: child._id, studentIds: [child._id] });
  res.json({ conversations: convos.map((c) => shapeConversation(c, child._id, { canPost: false })) });
});

// GET /api/family/children/:childId/conversations/:id (read-only; never marks read)
export const getChildConversation = asyncHandler(async (req, res) => {
  const child = await loadOwnChild(req.user, req.params.childId);
  const convo = await findConversation(req.params.id);
  if (!CHAT_TYPES.includes(convo.type) || !idIn(convo.participants, child._id)) {
    throw httpError(404, 'Conversation not found for this child.');
  }
  const page = await fetchHistory(convo._id, { before: parseBefore(req.query.before), limit: parseLimit(req.query.limit), viewer: child });
  await recordAudit(req, { action: AUDIT_ACTIONS.FAMILY_CONVERSATION_READ, targetType: 'Conversation', targetId: convo._id, studentIds: [child._id] });
  res.json({ conversation: shapeConversation(convo, child._id, { canPost: false }), ...page });
});

// GET /api/family/children/:childId/controls
export const getChildControls = asyncHandler(async (req, res) => {
  const child = await loadOwnChild(req.user, req.params.childId);
  res.json({ controls: controlsOf(child) });
});

// PUT /api/family/children/:childId/controls { locked, disabled }
export const putChildControls = asyncHandler(async (req, res) => {
  const child = await loadOwnChild(req.user, req.params.childId);
  const controls = sanitizeControls(req.body, 'controls');
  await User.updateOne({ _id: child._id }, { $set: { parentControls: controls } });
  await recordAudit(req, {
    action: AUDIT_ACTIONS.FAMILY_CONTROLS_UPDATE, targetType: 'User', targetId: child._id, studentIds: [child._id],
    meta: { disabled: controls.disabled.length, locked: Object.keys(controls.locked).length },
  });
  emitToUsers([child._id], 'settings:updated', {});
  res.json({ controls });
});
