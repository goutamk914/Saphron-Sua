import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import Ticket, { TICKET_STATUSES, TICKET_PRIORITIES, TICKET_CATEGORIES } from '../models/Ticket.js';
import User from '../models/User.js';
import { optionalQueryEnum, optionalQueryId, assertId, requireText, optionalText, parseLimit, parseBefore } from '../utils/validate.js';
import { notify } from '../utils/notify.js';
import { isAdmin } from '../middleware/rbac.js';

export const TICKET_LIMITS = Object.freeze({ TITLE: 200, DESCRIPTION: 4000, NOTE: 2000, HISTORY_MAX: 500, PER_DAY: 20 });
const DAY_MS = 24 * 60 * 60 * 1000;

function assertHistoryRoom(t, adding) {
  if (t.history.length + adding > TICKET_LIMITS.HISTORY_MAX) throw httpError(409, 'This ticket has too many updates. Open a new ticket.');
}

async function parseAssignee(v) {
  if (v === null || v === '') return null;
  const id = assertId(v, 'assignedTo');
  if (!(await User.exists({ _id: id, role: 'admin', isActive: true }))) throw httpError(400, 'assignedTo must be an active admin.');
  return id;
}

// GET /api/tickets - admins see all; others see their own.
export const listTickets = asyncHandler(async (req, res) => {
  const me = req.user;
  const status = optionalQueryEnum(req.query.status, 'status', TICKET_STATUSES);
  const category = optionalQueryEnum(req.query.category, 'category', TICKET_CATEGORIES);
  const assignedTo = optionalQueryId(req.query.assignedTo, 'assignedTo');
  const filter = {};
  if (!isAdmin(req)) filter.submittedBy = me._id;
  if (status) filter.status = status;
  if (category) filter.category = category;
  if (assignedTo) filter.assignedTo = assignedTo;
  const before = parseBefore(req.query.before);
  if (before) filter.createdAt = { $lt: before };
  const limit = parseLimit(req.query.limit);

  const rows = await Ticket.find(filter)
    .select('-history')
    .sort({ createdAt: -1 })
    .limit(limit + 1)
    .populate('submittedBy', 'displayName role')
    .populate('assignedTo', 'displayName role')
    .lean();
  res.json({ tickets: rows.slice(0, limit), hasMore: rows.length > limit });
});

// GET /api/tickets/:id - full detail + history.
export const getTicket = asyncHandler(async (req, res) => {
  const t = await Ticket.findById(assertId(req.params.id, 'ticket id'))
    .populate('submittedBy', 'displayName role')
    .populate('assignedTo', 'displayName role')
    .populate('history.by', 'displayName role');
  if (!t) throw httpError(404, 'Ticket not found.');
  if (!isAdmin(req) && String(t.submittedBy._id) !== String(req.user._id)) {
    throw httpError(403, 'You may only view your own tickets.');
  }
  res.json({ ticket: t });
});

// POST /api/tickets - submit a ticket.
export const createTicket = asyncHandler(async (req, res) => {
  const title = requireText(req.body?.title, 'title', TICKET_LIMITS.TITLE);
  const description = requireText(req.body?.description, 'description', TICKET_LIMITS.DESCRIPTION);
  const { category, priority } = req.body || {};
  if (!TICKET_CATEGORIES.includes(category)) throw httpError(400, `category must be one of ${TICKET_CATEGORIES.join(', ')}.`);
  const today = await Ticket.countDocuments({ submittedBy: req.user._id, createdAt: { $gte: new Date(Date.now() - DAY_MS) } });
  if (today >= TICKET_LIMITS.PER_DAY) throw httpError(429, 'You have opened many tickets today. Please try again tomorrow.');
  const ticket = await Ticket.create({
    title,
    description,
    category,
    priority: TICKET_PRIORITIES.includes(priority) ? priority : 'medium',
    submittedBy: req.user._id,
    history: [{ by: req.user._id, action: 'created', note: 'Ticket submitted.' }],
  });
  res.status(201).json({ ticket });
});

// PATCH /api/tickets/:id - admin updates status/priority/assignment.
export const updateTicket = asyncHandler(async (req, res) => {
  const t = await Ticket.findById(assertId(req.params.id, 'ticket id'));
  if (!t) throw httpError(404, 'Ticket not found.');
  const { status, priority } = req.body || {};
  const note = optionalText(req.body?.note, 'note', TICKET_LIMITS.NOTE);
  const assignedTo = req.body?.assignedTo === undefined ? undefined : await parseAssignee(req.body.assignedTo);
  const events = [];

  if (status && TICKET_STATUSES.includes(status) && status !== t.status) {
    events.push({ by: req.user._id, action: `status:${t.status}->${status}` });
    t.status = status;
    if (status === 'resolved') t.resolvedAt = new Date();
  }
  if (priority && TICKET_PRIORITIES.includes(priority) && priority !== t.priority) {
    events.push({ by: req.user._id, action: `priority:${t.priority}->${priority}` });
    t.priority = priority;
  }
  if (assignedTo !== undefined && String(assignedTo) !== String(t.assignedTo || '')) {
    events.push({ by: req.user._id, action: 'assigned', note: `Assigned to ${assignedTo}` });
    t.assignedTo = assignedTo || null;
  }
  if (note) events.push({ by: req.user._id, action: 'comment', note });

  assertHistoryRoom(t, events.length);
  t.history.push(...events);
  await t.save();

  if (events.length) {
    await notify(t.submittedBy, {
      type: 'ticket',
      title: `Ticket updated: ${t.title}`,
      body: `Status is now "${t.status}".`,
      link: `/tickets/${t._id}`,
      refModel: 'Ticket',
      refId: t._id,
    });
  }
  res.json({ ticket: t });
});

// POST /api/tickets/:id/comment - add a comment (submitter or admin).
export const commentTicket = asyncHandler(async (req, res) => {
  const t = await Ticket.findById(assertId(req.params.id, 'ticket id'));
  if (!t) throw httpError(404, 'Ticket not found.');
  if (!isAdmin(req) && String(t.submittedBy) !== String(req.user._id)) {
    throw httpError(403, 'Not allowed.');
  }
  const note = requireText(req.body?.note, 'note', TICKET_LIMITS.NOTE);
  assertHistoryRoom(t, 1);
  t.history.push({ by: req.user._id, action: 'comment', note });
  await t.save();
  res.json({ ticket: t });
});
