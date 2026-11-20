/**
 * Public entry point for the message safety analyzer.
 *
 *   import { analyzeMessage } from '../utils/safety/index.js';
 *   const result = analyzeMessage(body, { senderRole: 'student' });
 *   if (result.escalate) notifyTeacherNow(result.summary);
 */
import { LEXICON } from './lexicon.js';

export { analyzeMessage } from './analyzer.js';
export { normalize } from './normalize.js';
export { SEVERITY_ORDER } from './severity.js';

/** { self_harm: 'Self-harm / suicide', ... } */
export const CATEGORY_LABELS = Object.freeze(
  Object.fromEntries(LEXICON.map((category) => [category.id, category.label])),
);
