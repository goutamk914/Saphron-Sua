const CHOICE = ['single_choice', 'multiple_choice', 'yes_no'];
const TEXT_SAMPLES_MAX = 50;

/** Per-question summary over plain responses [{ answers: [{ questionId, value }] }] (pure). */
export function summarizeQuestion(q, responses) {
  const answers = responses
    .map((r) => (r.answers || []).find((a) => String(a.questionId) === String(q._id))?.value)
    .filter((v) => v !== undefined);
  let summary;
  if (CHOICE.includes(q.type)) {
    const counts = {};
    for (const v of answers) (Array.isArray(v) ? v : [v]).forEach((opt) => { counts[opt] = (counts[opt] || 0) + 1; });
    summary = { type: 'distribution', counts };
  } else if (q.type === 'rating') {
    const nums = answers.map(Number).filter((n) => !Number.isNaN(n));
    summary = { type: 'rating', avg: nums.length ? +(nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2) : 0, count: nums.length };
  } else {
    summary = { type: 'text', samples: answers.slice(0, TEXT_SAMPLES_MAX) };
  }
  return { questionId: q._id, prompt: q.prompt, qType: q.type, responses: answers.length, summary };
}
