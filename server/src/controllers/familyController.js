import Conversation from '../models/Conversation.js';
import User from '../models/User.js';
import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import { assertId, idIn, parseLimit, parseBefore } from '../utils/validate.js';
import { sanitizeControls, parentControlsFor } from '../utils/settings.js';
import { emitToUsers } from '../realtime/bus.js';
import { shapeConversation, PARTICIPANT_FIELDS } from '../services/messaging/shape.js';
import { findConversation, CHAT_TYPES } from '../services/messaging/access.js';
import { fetchHistory } from '../services/messaging/history.js';

const CHILD_FIELDS = 'displayName gradeLevel classroom role guardians parentControls photoURL';
const LIST_MAX = 200;

const controlsOf = (child) => parentControlsFor({ role: 'student', parentControls: child.parentControls });

/** The child must be listed in this parent's `children` and be a student. */
async function loadOwnChild(parent, childId) {
  const id = assertId(childId, 'childId');
  if (!idIn(parent.children, id)) throw httpError(403, 'This child is not linked to your account.');
  const child = await User.findOne({ _id: id, role: 'student' }).select(CHILD_FIELDS).lean();
  if (!child) throw httpError(404, 'Child not found.');
  return child;
}

// GET /api/family/children
export const listChildren = asyncHandler(async (req, res) => {
  const kids = await User.find({ _id: { $in: req.user.children || [] }, role: 'student' }).select(CHILD_FIELDS)
    .populate('classroom', 'name gradeLevel').lean();
  const counts = await Promise.all(kids.map((k) => Conversation.countDocuments({ participants: k._id, type: { $in: CHAT_TYPES } })));
  const children = kids.map((k, i) => ({
    _id: String(k._id), displayName: k.displayName, gradeLevel: k.gradeLevel || '', photoURL: k.photoURL || '',
    classroom: k.classroom || null, conversationCount: counts[i], controls: controlsOf(k),
  }));
  res.json({ children });
});

// GET /api/family/children/:childId/conversations (read-only)
export const listChildConversations = asyncHandler(async (req, res) => {
  const child = await loadOwnChild(req.user, req.params.childId);
  const convos = await Conversation.find({ participants: child._id, type: { $in: CHAT_TYPES } })
    .sort({ lastMessageAt: -1 }).limit(LIST_MAX).populate('participants', PARTICIPANT_FIELDS).lean();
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
  emitToUsers([child._id], 'settings:updated', {});
  res.json({ controls });
});
