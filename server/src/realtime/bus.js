// Thin event bus between controllers and Socket.IO. Every function is a safe
// no-op when the socket server has not been initialized (tests, scripts).
let io = null;
const onlineCounts = new Map(); // userId -> number of live sockets
const resetListeners = new Set(); // called with a user id whenever that user's sockets are dropped

/** Register a callback for disconnectUser (e.g. to forget cached conversation membership). */
export function onUserReset(fn) {
  resetListeners.add(fn);
}

export const userRoom = (id) => `user:${String(id)}`;

export function setIo(server) {
  io = server;
}

export function getIo() {
  return io;
}

export function emitToUsers(ids, event, payload) {
  if (!io || !ids) return;
  const rooms = [...new Set([].concat(ids).filter(Boolean).map((id) => userRoom(id._id ?? id)))];
  if (rooms.length) io.to(rooms).emit(event, payload);
}

/** Returns true when this was the user's first live socket. */
export function markOnline(userId) {
  const key = String(userId);
  const next = (onlineCounts.get(key) || 0) + 1;
  onlineCounts.set(key, next);
  return next === 1;
}

/** Returns true when the user has no more live sockets. */
export function markOffline(userId) {
  const key = String(userId);
  const next = Math.max(0, (onlineCounts.get(key) || 0) - 1);
  if (next === 0) onlineCounts.delete(key);
  else onlineCounts.set(key, next);
  return next === 0;
}

export const onlineCount = (userId) => onlineCounts.get(String(userId)) || 0;
export const isOnline = (userId) => onlineCount(userId) > 0;

/**
 * Force every live socket of these users to disconnect (they must reconnect and
 * re-authenticate, picking up a new role, relationships or deactivation).
 */
export function disconnectUser(ids) {
  if (!ids) return;
  for (const id of new Set([].concat(ids).filter(Boolean).map((x) => String(x._id ?? x)))) {
    resetListeners.forEach((fn) => fn(id));
    if (io) io.in(userRoom(id)).disconnectSockets(true);
  }
}

export function resetBus() {
  io = null;
  onlineCounts.clear();
}
