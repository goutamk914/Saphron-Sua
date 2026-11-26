import { analyzeMessage, SEVERITY_ORDER } from '../utils/safety/index.js';
import Message from '../models/Message.js';
import { decrypt, AAD } from '../utils/crypto.js';

// The analyzer sees one message at a time, so we also scan the sender's recent
// messages in the same conversation joined together. This catches grooming or
// threats split across several short messages.
export const WINDOW_SIZE = 5;
export const WINDOW_MS = 30 * 60 * 1000;
const JOINER = '. ';

export const severityRank = (s) => Math.max(0, SEVERITY_ORDER.indexOf(s));

async function senderWindow(message) {
  const since = new Date(message.createdAt.getTime() - WINDOW_MS);
  const rows = await Message.find({
    conversation: message.conversation, sender: message.sender, kind: 'text',
    createdAt: { $gte: since, $lte: message.createdAt },
  }).sort({ createdAt: -1, _id: -1 }).limit(WINDOW_SIZE).lean();
  return rows.reverse().map((m) => decrypt(m.body, m.encrypted, AAD.MESSAGE_BODY));
}

/**
 * Analyze a student message alone and in combination with their recent messages.
 * The combined result is used only when it is MORE severe than every message in
 * the window scored on its own (so a benign follow-up never re-flags old text).
 */
export async function analyzeWithWindow(message, body) {
  const single = await analyzeMessage(body, { senderRole: 'student' });
  const window = await senderWindow(message);
  if (window.length < 2) return single;
  const [combined, ...individual] = await Promise.all([
    analyzeMessage(window.join(JOINER), { senderRole: 'student' }),
    ...window.slice(0, -1).map((text) => analyzeMessage(text, { senderRole: 'student' })),
  ]);
  const baseline = Math.max(severityRank(single?.severity), ...individual.map((r) => severityRank(r?.severity)));
  return severityRank(combined?.severity) > baseline ? { ...combined, combined: true } : single;
}
