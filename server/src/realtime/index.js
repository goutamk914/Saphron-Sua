import { Server } from 'socket.io';
import { corsOrigin } from '../config/env.js';
import { dbState } from '../config/db.js';
import { verifyToken, resolveUser } from '../middleware/auth.js';
import { effectiveSettings } from '../utils/settings.js';
import { loadSchoolFor } from '../services/orgContext.js';
import { setIo, userRoom, markOnline, markOffline, onlineCount } from './bus.js';
import { registerHandlers } from './handlers.js';
import { broadcastPresence } from './presence.js';
import { SOCKET_LIMITS, eventGuard } from './guard.js';
import { clientIpFrom, takeHandshake } from '../http/rateLimits.js';

const USER_FIELDS_FOR_SOCKET = ['_id', 'role', 'displayName', 'school', 'settings', 'parentControls', 'children', 'guardians'];
const MS_PER_SECOND = 1000;

/** Per-IP handshake throttle, before any token verification or DB work. */
function throttleHandshake(socket, next) {
  const ip = clientIpFrom(socket.handshake.address, socket.handshake.headers?.['x-forwarded-for']);
  if (takeHandshake(ip)) return next();
  return next(new Error('Too many connection attempts. Please wait a minute and retry.'));
}

async function authenticateSocket(socket, next) {
  try {
    if (dbState() !== 'connected') throw new Error('Service is starting up. Please retry shortly.');
    const identity = await verifyToken(socket.handshake.auth?.token, { forceRevocationCheck: true });
    const doc = await resolveUser(identity, { provision: false });
    if (onlineCount(doc._id) >= SOCKET_LIMITS.MAX_CONNECTIONS_PER_USER) throw new Error('Too many open connections for this account.');
    const plain = doc.toObject();
    socket.data.user = Object.fromEntries(USER_FIELDS_FOR_SOCKET.map((k) => [k, plain[k]]));
    socket.data.tokenExpMs = identity.exp ? identity.exp * MS_PER_SECOND : undefined;
    next();
  } catch (err) {
    next(new Error(err.message || 'Unauthorized'));
  }
}

async function showsOnline(user) {
  return effectiveSettings(user, await loadSchoolFor(user)).values['privacy.showOnline'] !== false;
}

async function onConnection(socket) {
  const user = socket.data.user;
  socket.join(userRoom(user._id));
  socket.use(eventGuard(socket));
  // Count the socket and register the disconnect handler before any await so the
  // online count can never leak if the client drops during setup.
  const isFirst = markOnline(user._id);
  let showOnline = null;
  socket.on('disconnect', () => {
    if (!markOffline(user._id) || showOnline === false) return;
    broadcastPresence(user, false, true).catch((err) => console.warn('[realtime] presence failed:', err.message));
  });
  registerHandlers(socket);
  showOnline = await showsOnline(user);
  if (isFirst && socket.connected) await broadcastPresence(user, true, showOnline);
}

/** Attach Socket.IO (path /socket.io) to an http.Server. */
export function initRealtime(httpServer) {
  const io = new Server(httpServer, {
    path: '/socket.io',
    cors: { origin: corsOrigin(), credentials: false },
    maxHttpBufferSize: SOCKET_LIMITS.MAX_BUFFER_BYTES,
  });
  io.use(throttleHandshake);
  io.use(authenticateSocket);
  io.on('connection', (socket) => {
    onConnection(socket).catch((err) => console.warn('[realtime] connection setup failed:', err.message));
  });
  setIo(io);
  return io;
}
