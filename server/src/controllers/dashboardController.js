import { asyncHandler } from '../utils/asyncHandler.js';
import { Conversation } from '../models/Message.js';
import SafetyAlert from '../models/SafetyAlert.js';
import { alertScopeFilter } from '../services/safetyScope.js';
import Ticket from '../models/Ticket.js';
import Event from '../models/Event.js';
import Notification from '../models/Notification.js';
import Reward from '../models/Reward.js';
import Survey from '../models/Survey.js';
import User from '../models/User.js';
import { effectiveForRequest } from '../services/orgContext.js';
import { eventVisibilityFilter } from './eventController.js';
import { withSafePhoto } from '../utils/profile.js';
import Contact from '../models/Contact.js';
import { isMember, orgScope } from '../services/tenancy.js';

const EVENT_FIELDS = 'title startsAt endsAt location category allDay classroom';
const UPCOMING_MAX = 5;

/** Sum of my unread counters across conversations, computed in the database. */
async function unreadTotal(me) {
  const key = `$unread.${String(me._id)}`;
  const [row] = await Conversation.aggregate([
    { $match: { participants: me._id } },
    { $group: { _id: null, total: { $sum: { $ifNull: [key, 0] } } } },
  ]);
  return row?.total || 0;
}

async function upcomingEventsFor(me, disabled, now) {
  if (disabled.includes('events')) return [];
  const visible = await eventVisibilityFilter(me);
  return Event.find({ $and: [visible, { startsAt: { $gte: now } }] }).select(EVENT_FIELDS).sort({ startsAt: 1 }).limit(UPCOMING_MAX).lean();
}

/** General (member) account: contact requests waiting, unread messages and notifications. No org content. */
async function memberDashboard(me) {
  const [unreadNotifications, unreadMessages, contactRequests, contacts] = await Promise.all([
    Notification.countDocuments({ recipient: me._id, read: false }),
    unreadTotal(me),
    Contact.countDocuments({ recipient: me._id, status: 'pending' }),
    Contact.countDocuments({ status: 'accepted', $or: [{ requester: me._id }, { recipient: me._id }] }),
  ]);
  return {
    role: me.role, platformRole: me.platformRole || null, unreadNotifications, unreadMessages, upcomingEvents: [], contactRequests, contacts,
  };
}

// GET /api/dashboard - role-tailored summary payload.
export const getDashboard = asyncHandler(async (req, res) => {
  const me = req.user;
  const now = new Date();
  if (isMember(me)) return res.json(await memberDashboard(me));

  const { disabled } = await effectiveForRequest(req);
  const rewardsOff = disabled.includes('rewards');
  // Shared: unread notifications + count, upcoming events (same visibility as /api/events), unread messages.
  const [unreadNotifications, upcomingEvents, unreadMessages] = await Promise.all([
    Notification.countDocuments({ recipient: me._id, read: false }),
    upcomingEventsFor(me, disabled, now),
    disabled.includes('messages') ? 0 : unreadTotal(me),
  ]);

  const base = {
    role: me.role,
    unreadNotifications,
    unreadMessages,
    upcomingEvents,
  };

  if (me.role === 'admin') {
    const [openTickets, inProgress, resolvedToday, totalUsers, pendingModeration, openSurveys] = await Promise.all([
      Ticket.countDocuments({ status: 'open' }),
      Ticket.countDocuments({ status: 'in_progress' }),
      Ticket.countDocuments({ status: 'resolved', resolvedAt: { $gte: new Date(now - 24 * 3600e3) } }),
      User.countDocuments({ isActive: true, ...orgScope(me.school) }),
      alertScopeFilter(me).then((scope) => SafetyAlert.countDocuments({ $and: [scope, { status: 'open' }] })),
      Survey.countDocuments({ status: 'open' }),
    ]);
    return res.json({
      ...base,
      tickets: { open: openTickets, inProgress, resolvedToday },
      totalUsers,
      pendingModeration,
      openSurveys,
    });
  }

  if (me.role === 'teacher') {
    const classIds = me.teachesClassrooms || [];
    const [pendingModeration, myTickets, mySurveys] = await Promise.all([
      alertScopeFilter(me).then((scope) => SafetyAlert.countDocuments({ $and: [scope, { status: 'open' }] })),
      Ticket.countDocuments({ submittedBy: me._id, status: { $ne: 'resolved' } }),
      Survey.countDocuments({ createdBy: me._id }),
    ]);
    return res.json({ ...base, pendingModeration, myOpenTickets: myTickets, mySurveys, classroomCount: classIds.length });
  }

  if (me.role === 'parent') {
    const childIds = me.children || [];
    const [openTickets, childRewards] = await Promise.all([
      Ticket.countDocuments({ submittedBy: me._id, status: { $ne: 'resolved' } }),
      rewardsOff ? 0 : Reward.countDocuments({ student: { $in: childIds } }),
    ]);
    const children = (await User.find({ _id: { $in: childIds }, guardians: me._id }).select('displayName gradeLevel photoURL').lean()).map(withSafePhoto);
    return res.json({ ...base, myOpenTickets: openTickets, children, childRewardCount: childRewards });
  }

  if (me.role !== 'student') return res.json(base); // unknown role: shared counts only, never another role's data
  if (rewardsOff) return res.json({ ...base, recentBadges: [], totalPoints: 0 });
  const myRewards = await Reward.find({ student: me._id }).populate('badge').sort({ awardedAt: -1 }).limit(6).lean();
  const points = myRewards.reduce((s, r) => s + (r.points || 0), 0);
  return res.json({ ...base, recentBadges: myRewards, totalPoints: points });
});
