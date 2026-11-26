import { asyncHandler } from '../utils/asyncHandler.js';
import User from '../models/User.js';
import Ticket from '../models/Ticket.js';
import Event from '../models/Event.js';
import Survey from '../models/Survey.js';
import SafetyAlert from '../models/SafetyAlert.js';
import { surveyResponseCounts } from '../services/surveys/responses.js';

// School-wide aggregates are full scans; cache them for a minute (admin dashboards refresh often).
const CACHE_MS = 60_000;
const TOP_N = 5;
let cached = null;

export const clearAnalyticsCache = () => { cached = null; };

async function topSurveys() {
  const surveys = await Survey.find().select('title status responses').sort({ createdAt: -1 }).limit(100).lean();
  const counts = await surveyResponseCounts(surveys);
  return surveys.map((s) => ({ _id: s._id, title: s.title, status: s.status, responses: counts.get(String(s._id)) || 0 }))
    .sort((a, b) => b.responses - a.responses).slice(0, TOP_N);
}

async function computeAnalytics() {
  const [usersByRole, ticketsByStatus, ticketAgg, eventParticipation, surveyStats, flaggedMessages] = await Promise.all([
    User.aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }]),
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
    SafetyAlert.countDocuments({ status: 'open' }),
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

// GET /api/admin/analytics - school-wide metrics for the dashboard (cached 60s).
export const getAnalytics = asyncHandler(async (_req, res) => {
  if (!cached || cached.expires <= Date.now()) cached = { data: await computeAnalytics(), expires: Date.now() + CACHE_MS };
  res.json(cached.data);
});
