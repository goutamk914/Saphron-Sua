import { asyncHandler } from '../utils/asyncHandler.js';
import User from '../models/User.js';
import Ticket from '../models/Ticket.js';
import Event from '../models/Event.js';
import Survey from '../models/Survey.js';
import SafetyAlert from '../models/SafetyAlert.js';
import { surveyResponseCounts } from '../services/surveys/responses.js';
import { orgScope } from '../services/tenancy.js';

// School-wide aggregates are full scans; cache them for a minute per organization (admin dashboards refresh often).
// User and safety counts are scoped to the admin's organization. Tickets, events and surveys have no
// school field yet (single-org deployment; see docs/API_V2.md §12 "Phase E").
const CACHE_MS = 60_000;
const TOP_N = 5;
const cache = new Map(); // schoolId -> { data, expires }

export const clearAnalyticsCache = () => { cache.clear(); };

async function topSurveys() {
  const surveys = await Survey.find().select('title status responses').sort({ createdAt: -1 }).limit(100).lean();
  const counts = await surveyResponseCounts(surveys);
  return surveys.map((s) => ({ _id: s._id, title: s.title, status: s.status, responses: counts.get(String(s._id)) || 0 }))
    .sort((a, b) => b.responses - a.responses).slice(0, TOP_N);
}

async function computeAnalytics(schoolId) {
  const [usersByRole, ticketsByStatus, ticketAgg, eventParticipation, surveyStats, flaggedMessages] = await Promise.all([
    User.aggregate([{ $match: orgScope(schoolId) }, { $group: { _id: '$role', count: { $sum: 1 } } }]),
    Ticket.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Ticket.aggregate([
      { $match: { status: 'resolved', resolvedAt: { $ne: null } } },
      { $project: { hours: { $divide: [{ $subtract: ['$resolvedAt', '$createdAt'] }, 3600000] } } },
      { $group: { _id: null, avgHours: { $avg: '$hours' }, count: { $sum: 1 } } },
    ]),
    Event.aggregate([
      { $project: { title: 1, going: { $size: { $filter: { input: '$rsvps', cond: { $eq: ['$$this.status', 'going'] } } } } } },
      { $sort: { going: -1 } },
      { $limit: TOP_N },
    ]),
    topSurveys(),
    SafetyAlert.countDocuments({ status: 'open', ...orgScope(schoolId) }),
  ]);
  return {
    usersByRole: Object.fromEntries(usersByRole.map((r) => [r._id, r.count])),
    ticketsByStatus: Object.fromEntries(ticketsByStatus.map((r) => [r._id, r.count])),
    avgResolutionHours: ticketAgg[0]?.avgHours ? +ticketAgg[0].avgHours.toFixed(1) : null,
    resolvedCount: ticketAgg[0]?.count || 0,
    topEvents: eventParticipation,
    topSurveys: surveyStats,
    flaggedMessages,
  };
}

// GET /api/admin/analytics - school-wide metrics for the dashboard (cached 60s per organization).
export const getAnalytics = asyncHandler(async (req, res) => {
  const key = String(req.user.school || 'none');
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return res.json(hit.data);
  const entry = { data: await computeAnalytics(req.user.school || null), expires: Date.now() + CACHE_MS };
  cache.set(key, entry);
  return res.json(entry.data);
});
