import { httpError } from '../../utils/asyncHandler.js';
import { requireText, optionalText } from '../../utils/validate.js';
import { QUESTION_TYPES } from '../../models/Survey.js';
import { parseDate, parseRoleList, parseIntInRange } from '../events/validate.js';

export const SURVEY_LIMITS = Object.freeze({
  TITLE: 200, DESCRIPTION: 2000, PROMPT: 500, OPTION: 200, OPTIONS_MAX: 20, QUESTIONS_MAX: 50, SHORT_TEXT: 500, LONG_TEXT: 2000,
  SCALE_MIN: 2, SCALE_MAX: 10,
});
const CHOICE_TYPES = ['single_choice', 'multiple_choice'];
const CADENCES = ['one_time', 'weekly', 'monthly', 'post_lesson', 'end_of_class'];
const STATUSES = ['draft', 'open', 'closed'];
const YES = ['yes', 'true'];
const NO = ['no', 'false'];

function parseQuestion(q, i) {
  if (!q || typeof q !== 'object') throw httpError(400, `questions[${i}] must be an object.`);
  const type = q.type;
  if (!QUESTION_TYPES.includes(type)) throw httpError(400, `questions[${i}].type must be one of ${QUESTION_TYPES.join(', ')}.`);
  const out = { prompt: requireText(q.prompt, `questions[${i}].prompt`, SURVEY_LIMITS.PROMPT), type, required: q.required === true };
  if (q._id) out._id = q._id;
  if (CHOICE_TYPES.includes(type)) {
    const options = Array.isArray(q.options) ? q.options.map((o, j) => requireText(o, `questions[${i}].options[${j}]`, SURVEY_LIMITS.OPTION)) : [];
    if (options.length < 2 || options.length > SURVEY_LIMITS.OPTIONS_MAX) throw httpError(400, `questions[${i}] needs 2-${SURVEY_LIMITS.OPTIONS_MAX} options.`);
    out.options = [...new Set(options)];
  }
  if (type === 'rating') out.scaleMax = parseIntInRange(q.scaleMax ?? 5, `questions[${i}].scaleMax`, SURVEY_LIMITS.SCALE_MIN, SURVEY_LIMITS.SCALE_MAX);
  return out;
}

export function parseQuestions(v) {
  if (!Array.isArray(v) || v.length === 0 || v.length > SURVEY_LIMITS.QUESTIONS_MAX) {
    throw httpError(400, `Between 1 and ${SURVEY_LIMITS.QUESTIONS_MAX} questions are required.`);
  }
  return v.map(parseQuestion);
}

const enumOf = (v, allowed, name) => {
  if (v === undefined) return undefined;
  if (!allowed.includes(v)) throw httpError(400, `${name} must be one of ${allowed.join(', ')}.`);
  return v;
};

/** Validated survey fields; `partial` leaves absent fields undefined. */
export function parseSurveyInput(b = {}, { partial = false } = {}) {
  const out = {
    title: partial && b.title === undefined ? undefined : requireText(b.title, 'title', SURVEY_LIMITS.TITLE),
    description: optionalText(b.description, 'description', SURVEY_LIMITS.DESCRIPTION),
    audienceRoles: parseRoleList(b.audienceRoles, 'audienceRoles'),
    anonymous: b.anonymous === undefined ? undefined : b.anonymous === true,
    cadence: enumOf(b.cadence, CADENCES, 'cadence'),
    opensAt: parseDate(b.opensAt, 'opensAt'),
    closesAt: parseDate(b.closesAt, 'closesAt'),
    questions: partial && b.questions === undefined ? undefined : parseQuestions(b.questions),
    status: enumOf(b.status, STATUSES, 'status'),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

function checkValue(q, value) {
  const label = `Answer to "${q.prompt.slice(0, 40)}"`;
  const bad = () => httpError(400, `${label} is not valid.`);
  switch (q.type) {
    case 'single_choice': if (!q.options.includes(value)) throw bad(); return value;
    case 'multiple_choice': {
      const list = Array.isArray(value) ? value : [value];
      if (!list.length || list.some((v) => !q.options.includes(v))) throw bad();
      return [...new Set(list)];
    }
    case 'rating': if (!Number.isInteger(Number(value)) || Number(value) < 1 || Number(value) > (q.scaleMax || 5)) throw bad(); return Number(value);
    case 'yes_no': {
      const v = String(value).toLowerCase();
      if (![...YES, ...NO].includes(v)) throw bad();
      return YES.includes(v) ? 'Yes' : 'No';
    }
    case 'short_text': return requireText(String(value ?? ''), label, SURVEY_LIMITS.SHORT_TEXT);
    default: return requireText(String(value ?? ''), label, SURVEY_LIMITS.LONG_TEXT);
  }
}

const isBlank = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

/** Validate answers against the survey's questions (type, options, range, length, required). */
export function validateAnswers(survey, answers) {
  if (!Array.isArray(answers) || answers.length > survey.questions.length) throw httpError(400, 'answers must be an array with one entry per question.');
  const byId = new Map(survey.questions.map((q) => [String(q._id), q]));
  const seen = new Map();
  for (const a of answers) {
    const q = byId.get(String(a?.questionId));
    if (!q) throw httpError(400, 'An answer refers to an unknown question.');
    if (seen.has(String(q._id))) throw httpError(400, 'Each question may be answered once.');
    if (!isBlank(a.value)) seen.set(String(q._id), { questionId: q._id, value: checkValue(q, a.value) });
  }
  const missing = survey.questions.find((q) => q.required && !seen.has(String(q._id)));
  if (missing) throw httpError(400, 'Answer all required questions.');
  return [...seen.values()];
}
