import SurveyResponse, { SurveyReceipt } from '../../models/SurveyResponse.js';
import { httpError } from '../../utils/asyncHandler.js';

const idStr = (x) => String(x?._id ?? x);

/** Map surveyId -> response count (legacy embedded + collection). Expects `responses` loaded or omitted. */
export async function surveyResponseCounts(surveys) {
  const ids = surveys.map((s) => s._id);
  const rows = await SurveyResponse.aggregate([{ $match: { survey: { $in: ids } } }, { $group: { _id: '$survey', n: { $sum: 1 } } }]);
  const fromCollection = new Map(rows.map((r) => [idStr(r._id), r.n]));
  return new Map(surveys.map((s) => [idStr(s), (s.legacyCount ?? (s.responses || []).length) + (fromCollection.get(idStr(s)) || 0)]));
}

/** Set of survey ids the user has answered (receipts + legacy embedded respondents). */
export async function answeredBy(userId, surveys) {
  const receipts = await SurveyReceipt.find({ user: userId, survey: { $in: surveys.map((s) => s._id) } }).select('survey').lean();
  const legacy = surveys.filter((s) => (s.legacyRespondents || []).some((r) => idStr(r) === idStr(userId)));
  return new Set([...receipts.map((r) => idStr(r.survey)), ...legacy.map(idStr)]);
}

/**
 * Store one response per user per survey. The unique receipt is written first, so
 * concurrent duplicates lose with 409; anonymous responses carry no respondent.
 */
export async function storeResponse(survey, userId, answers) {
  if ((survey.responses || []).some((r) => idStr(r.respondent) === idStr(userId))) throw httpError(409, 'You have already responded.');
  try {
    await SurveyReceipt.create({ survey: survey._id, user: userId });
  } catch (err) {
    if (err.code === 11000) throw httpError(409, 'You have already responded.');
    throw err;
  }
  try {
    await SurveyResponse.create({ survey: survey._id, respondent: survey.anonymous ? undefined : userId, answers });
  } catch (err) {
    await SurveyReceipt.deleteOne({ survey: survey._id, user: userId });
    throw err;
  }
}

/** Every response (legacy + collection) as plain objects; anonymous ones without respondent. */
export async function allResponses(survey) {
  const rows = await SurveyResponse.find({ survey: survey._id }).sort({ submittedAt: 1 }).lean();
  const strip = (r) => (survey.anonymous ? { ...r, respondent: undefined } : r);
  return [...(survey.responses || []).map((r) => (r.toObject ? r.toObject() : r)), ...rows].map(strip);
}

/** True when anyone has answered (freezes anonymity and questions). */
export async function hasResponses(survey) {
  return (survey.responses || []).length > 0 || Boolean(await SurveyResponse.exists({ survey: survey._id }));
}
