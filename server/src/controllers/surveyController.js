import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import Survey from '../models/Survey.js';
import User, { ORG_ROLES } from '../models/User.js';
import { orgScope } from '../services/tenancy.js';
import { notifyMany } from '../utils/notify.js';
import { assertId, parseLimit, parseBefore } from '../utils/validate.js';
import { roleAudience } from '../services/classroomScope.js';
import { classroomIdsFor, resolveAudienceIds } from '../services/channelService.js';
import { parseSurveyInput, validateAnswers } from '../services/surveys/validate.js';
import { surveyResponseCounts, answeredBy, storeResponse, allResponses, hasResponses } from '../services/surveys/responses.js';
import { summarizeQuestion } from '../services/surveys/analytics.js';

const isOwner = (s, me) => me.role === 'admin' || String(s.createdBy?._id ?? s.createdBy) === String(me._id);

/** Open, in its time window, and addressed to my role - or my own (creator) / any (admin). */
export function surveyVisibleTo(user, now = new Date()) {
  if (user.role === 'admin') return {};
  const live = {
    $and: [
      { status: 'open' }, roleAudience('audienceRoles', user.role),
      { $or: [{ opensAt: null }, { opensAt: { $lte: now } }] },
      { $or: [{ closesAt: null }, { closesAt: { $gt: now } }] },
    ],
  };
  return { $or: [{ createdBy: user._id }, live] };
}

async function loadVisibleSurvey(user, id) {
  const s = await Survey.findOne({ $and: [{ _id: assertId(id, 'survey id') }, surveyVisibleTo(user)] }).populate('createdBy', 'displayName role');
  if (!s) throw httpError(404, 'Survey not found.');
  return s;
}

// GET /api/surveys?before=&limit= - surveys I may answer, plus my own.
export const listSurveys = asyncHandler(async (req, res) => {
  const me = req.user;
  const before = parseBefore(req.query.before);
  const limit = parseLimit(req.query.limit);
  const filter = { $and: [surveyVisibleTo(me), ...(before ? [{ createdAt: { $lt: before } }] : [])] };
  const surveys = await Survey.find(filter).select('-responses').sort({ createdAt: -1 }).limit(limit + 1)
    .populate('createdBy', 'displayName role').lean();
  const page = surveys.slice(0, limit);
  const legacy = await Survey.find({ _id: { $in: page.map((s) => s._id) } }).select('responses.respondent').lean();
  const legacyById = new Map(legacy.map((s) => [String(s._id), s.responses || []]));
  const withLegacy = page.map((s) => ({ ...s, legacyCount: legacyById.get(String(s._id)).length, legacyRespondents: legacyById.get(String(s._id)).map((r) => r.respondent) }));
  const [counts, answered] = await Promise.all([surveyResponseCounts(withLegacy), answeredBy(me._id, withLegacy)]);
  const shaped = withLegacy.map(({ legacyCount: _count, legacyRespondents: _respondents, ...s }) => ({
    ...s, responseCount: counts.get(String(s._id)) || 0, respondedByMe: answered.has(String(s._id)),
  }));
  res.json({ surveys: shaped, hasMore: surveys.length > limit });
});

// GET /api/surveys/:id - respondents get questions only; owners also get responses.
export const getSurvey = asyncHandler(async (req, res) => {
  const s = await loadVisibleSurvey(req.user, req.params.id);
  const owner = isOwner(s, req.user);
  const { responses: _legacy, ...obj } = s.toObject();
  res.json({ survey: owner ? { ...obj, responses: await allResponses(s) } : obj, isOwner: owner });
});

/** Who hears about a newly opened survey: admins notify the role audience; teachers only their classrooms. */
async function audienceIds(survey, creator) {
  const roles = (survey.audienceRoles?.length ? survey.audienceRoles : ORG_ROLES).filter((r) => ORG_ROLES.includes(r));
  if (creator.role === 'admin') {
    const users = await User.find({ role: { $in: roles }, isActive: true, ...orgScope(creator.school) }).select('_id').lean();
    return users.map((u) => u._id);
  }
  const classrooms = await classroomIdsFor(creator);
  if (!classrooms.length) return [];
  return resolveAudienceIds({ school: creator.school, channel: { audience: { roles, classrooms } } });
}

async function notifyFirstOpen(survey, creator) {
  if (survey.status !== 'open' || survey.notifiedAt) return;
  const claimed = await Survey.updateOne({ _id: survey._id, notifiedAt: null }, { $set: { notifiedAt: new Date() } });
  if (!claimed.modifiedCount) return;
  const ids = (await audienceIds(survey, creator)).filter((id) => String(id) !== String(creator._id));
  await notifyMany(ids, {
    type: 'survey', title: `New survey: ${survey.title}`,
    body: survey.anonymous ? 'Your feedback is anonymous.' : 'Please share your feedback.',
    link: `/surveys/${survey._id}`, refModel: 'Survey', refId: survey._id,
  });
}

// POST /api/surveys - admin/teacher builds a survey.
export const createSurvey = asyncHandler(async (req, res) => {
  const fields = parseSurveyInput(req.body || {});
  const survey = await Survey.create({
    audienceRoles: [], anonymous: false, cadence: 'one_time', opensAt: new Date(),
    ...fields, status: fields.status === 'open' ? 'open' : 'draft', createdBy: req.user._id,
  });
  await notifyFirstOpen(survey, req.user);
  res.status(201).json({ survey });
});

// PATCH /api/surveys/:id - update / open / close. Anonymity and questions freeze once anyone answered.
export const updateSurvey = asyncHandler(async (req, res) => {
  const s = await Survey.findById(assertId(req.params.id, 'survey id'));
  if (!s) throw httpError(404, 'Survey not found.');
  if (!isOwner(s, req.user)) throw httpError(403, 'Not allowed.');
  const fields = parseSurveyInput(req.body || {}, { partial: true });
  const freezes = (fields.anonymous !== undefined && fields.anonymous !== s.anonymous) || fields.questions !== undefined;
  if (freezes && await hasResponses(s)) throw httpError(409, 'Questions and anonymity cannot change after people have responded.');
  s.set(fields);
  await s.save();
  await notifyFirstOpen(s, req.user);
  const { responses: _legacy, ...obj } = s.toObject();
  res.json({ survey: obj });
});

// POST /api/surveys/:id/respond { answers: [{ questionId, value }] } - once per user, validated.
export const respondSurvey = asyncHandler(async (req, res) => {
  const s = await loadVisibleSurvey(req.user, req.params.id);
  if (s.status !== 'open') throw httpError(400, 'This survey is not open.');
  const answers = validateAnswers(s, req.body?.answers);
  await storeResponse(s, req.user._id, answers);
  const counts = await surveyResponseCounts([s]);
  res.status(201).json({ ok: true, responseCount: counts.get(String(s._id)) });
});

// GET /api/surveys/:id/analytics - aggregated results (creator/admin only).
export const surveyAnalytics = asyncHandler(async (req, res) => {
  const s = await Survey.findById(assertId(req.params.id, 'survey id'));
  if (!s) throw httpError(404, 'Survey not found.');
  if (!isOwner(s, req.user)) throw httpError(403, 'Not allowed.');
  const responses = await allResponses(s);
  const perQuestion = s.questions.map((q) => summarizeQuestion(q, responses));
  res.json({ title: s.title, totalResponses: responses.length, anonymous: s.anonymous, perQuestion });
});
