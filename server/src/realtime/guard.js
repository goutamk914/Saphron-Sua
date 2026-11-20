// Per-socket protections applied to every client -> server event (pure helpers + socket.use middleware).
import { isValidId } from '../utils/validate.js';

export const SOCKET_LIMITS = Object.freeze({
  MAX_BUFFER_BYTES: 16 * 1024,
  MAX_CONNECTIONS_PER_USER: 10,
  EVENTS_PER_WINDOW: 20,
  WINDOW_MS: 5000,
  PRESENCE_IDS_MAX: 100,
});

/**
 * Token bucket: `capacity` events, refilled continuously over `windowMs`.
 * @returns {{ take: () => boolean }}
 */
export function createTokenBucket({ capacity, windowMs, now = Date.now }) {
  let tokens = capacity;
  let last = now();
  return {
    take() {
      const t = now();
      tokens = Math.min(capacity, tokens + ((t - last) / windowMs) * capacity);
      last = t;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
  };
}

/** @param {number|undefined} expMs token expiry in ms since epoch (undefined = never, e.g. demo) */
export const isTokenExpired = (expMs, nowMs = Date.now()) => typeof expMs === 'number' && nowMs >= expMs;

/** socket.use middleware: drop events past the token's expiry (and disconnect) or over the rate limit. */
export function eventGuard(socket, { now = Date.now } = {}) {
  const bucket = createTokenBucket({ capacity: SOCKET_LIMITS.EVENTS_PER_WINDOW, windowMs: SOCKET_LIMITS.WINDOW_MS, now });
  return (_packet, next) => {
    if (isTokenExpired(socket.data.tokenExpMs, now())) {
      socket.emit('auth:expired', {});
      socket.disconnect(true);
      return;
    }
    if (!bucket.take()) return; // over the limit: drop silently
    next();
  };
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** { conversationId } -> id string, or null when the payload is malformed. */
export function parseConversationPayload(payload) {
  if (!isPlainObject(payload) || !isValidId(payload.conversationId)) return null;
  return payload.conversationId;
}

/** { conversationId, isTyping? } -> { conversationId, isTyping } or null. */
export function parseTypingPayload(payload) {
  const conversationId = parseConversationPayload(payload);
  if (!conversationId) return null;
  if (payload.isTyping !== undefined && typeof payload.isTyping !== 'boolean') return null;
  return { conversationId, isTyping: payload.isTyping === true };
}

/** { userIds: string[] } (max 100 valid ids) -> ids, or null. */
export function parsePresencePayload(payload) {
  if (!isPlainObject(payload) || !Array.isArray(payload.userIds)) return null;
  if (payload.userIds.length > SOCKET_LIMITS.PRESENCE_IDS_MAX) return null;
  return [...new Set(payload.userIds.filter((id) => typeof id === 'string' && isValidId(id)))];
}
