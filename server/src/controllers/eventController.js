import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import Event, { RSVP_STATUSES } from '../models/Event.js';
import { notify } from '../utils/notify.js';
import { assertId, parseLimit } from '../utils/validate.js';
import { visibilityFilter, assertTargetClassroom } from '../services/classroomScope.js';
import { parseEventInput, parseDate, parseIntInRange, EVENT_LIMITS } from '../services/events/validate.js';

const LIST_DEFAULT = 100;
const LIST_MAX = 200;

/** Events a user may see: role audience + classroom scope; creators always see their own. */
export const eventVisibilityFilter = (user) => visibilityFilter(user, { rolesField: 'audienceRoles', ownerField: 'createdBy' });

const isEventOwner = (e, me) => me.role === 'admin' || String(e.createdBy?._id ?? e.createdBy) === String(me._id);

/** Viewers get their own RSVP and counts; only the creator/admin gets the attendee list. */
export function shapeEvent(e, me) {
  const { rsvps = [], ...rest } = e;
  const shaped = {
    ...rest,
    myRsvp: rsvps.find((r) => String(r.user) === String(me._id))?.status || null,
    rsvpCounts: rsvps.reduce((acc, r) => ({ ...acc, [r.status]: (acc[r.status] || 0) + 1 }), {}),
  };
  return isEventOwner(e, me) ? { ...shaped, rsvps } : shaped;
}

async function loadVisibleEvent(user, id) {
  const e = await Event.findOne({ $and: [{ _id: assertId(id, 'event id') }, await eventVisibilityFilter(user)] });
  if (!e) throw httpError(404, 'Event not found.');
  return e;
}

// GET /api/events?from=&to=&limit= - events visible to the current user, soonest first.
export const listEvents = asyncHandler(async (req, res) => {
  const me = req.user;
  const from = parseDate(req.query.from, 'from');
  const to = parseDate(req.query.to, 'to');
  const limit = parseLimit(req.query.limit, LIST_DEFAULT, LIST_MAX);
  const and = [await eventVisibilityFilter(me)];
  if (from || to) and.push({ startsAt: { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } });
  const events = await Event.find({ $and: and }).sort({ startsAt: 1 }).limit(limit + 1)
    .populate('createdBy', 'displayName role').populate('classroom', 'name gradeLevel').lean();
  res.json({ events: events.slice(0, limit).map((e) => shapeEvent(e, me)), hasMore: events.length > limit });
});

// POST /api/events - teacher/admin creates an event (teachers only for their own classrooms).
export const createEvent = asyncHandler(async (req, res) => {
  const fields = parseEventInput(req.body || {});
  const classroom = await assertTargetClassroom(req.user, req.body?.classroom);
  const event = await Event.create({
    audienceRoles: [], rsvpEnabled: true, reminderMinutesBefore: 1440, allDay: false,
    ...fields, classroom, createdBy: req.user._id,
  });
  res.status(201).json({ event: shapeEvent(event.toObject(), req.user) });
});

async function loadOwnedEvent(req) {
  const e = await Event.findById(assertId(req.params.id, 'event id'));
  if (!e) throw httpError(404, 'Event not found.');
  if (!isEventOwner(e, req.user)) throw httpError(403, 'Only the creator or an admin may change this event.');
  return e;
}

// PATCH /api/events/:id - update (creator or admin).
export const updateEvent = asyncHandler(async (req, res) => {
  const e = await loadOwnedEvent(req);
  const fields = parseEventInput(req.body || {}, { partial: true });
  e.set(fields);
  if (e.endsAt < e.startsAt) throw httpError(400, 'endsAt must be after startsAt.');
  await e.save();
  res.json({ event: shapeEvent(e.toObject(), req.user) });
});

// DELETE /api/events/:id
export const deleteEvent = asyncHandler(async (req, res) => {
  const e = await loadOwnedEvent(req);
  await e.deleteOne();
  res.json({ ok: true });
});

// POST /api/events/:id/rsvp { status, guests? } - only for events the user can see.
export const rsvp = asyncHandler(async (req, res) => {
  const { status } = req.body || {};
  if (!RSVP_STATUSES.includes(status)) throw httpError(400, `status must be one of ${RSVP_STATUSES.join(', ')}.`);
  const guests = parseIntInRange(req.body?.guests ?? 0, 'guests', 0, EVENT_LIMITS.GUESTS_MAX);
  const e = await loadVisibleEvent(req.user, req.params.id);
  if (!e.rsvpEnabled) throw httpError(400, 'RSVP is not enabled for this event.');
  const existing = e.rsvps.find((r) => String(r.user) === String(req.user._id));
  if (existing) existing.set({ status, guests, respondedAt: new Date() });
  else e.rsvps.push({ user: req.user._id, status, guests, respondedAt: new Date() });
  await e.save();
  if (String(e.createdBy) !== String(req.user._id)) {
    await notify(e.createdBy, {
      type: 'event', title: `RSVP: ${req.user.displayName} is ${status.replace('_', ' ')}`, body: e.title,
      link: '/events', refModel: 'Event', refId: e._id,
    });
  }
  res.json({ event: shapeEvent(e.toObject(), req.user) });
});
