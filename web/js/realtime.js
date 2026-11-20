// Socket.IO client wrapper with a tiny pub/sub. Views subscribe with on(event, fn) → off().
import { getToken } from './api.js';

const RETRY_BASE_MS = 2000;
const RETRY_MAX_MS = 30000;
const listeners = new Map();
let socket = null;
let connecting = null;
let wanted = false;
let retries = 0;
let retryTimer = null;
let everConnected = false;

function dispatch(event, payload) {
  (listeners.get(event) || new Set()).forEach((fn) => {
    try { fn(payload); } catch (e) { console.error('[realtime] listener for', event, 'failed', e); }
  });
}
export function on(event, fn) {
  const set = listeners.get(event) || new Set();
  set.add(fn);
  listeners.set(event, set);
  return () => set.delete(fn);
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Realtime client failed to load'));
    document.head.appendChild(s);
  });
}
async function loadIo() {
  if (window.io) return window.io;
  try {
    const mod = await import('/socket.io/socket.io.esm.min.js');
    const io = mod.io || mod.default;
    if (io) return io;
  } catch { /* older servers only serve the UMD build */ }
  await loadScript('/socket.io/socket.io.min.js');
  return window.io;
}

function scheduleManualReconnect() {
  if (!wanted || !socket || socket.active) return;
  clearTimeout(retryTimer);
  const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** retries++);
  retryTimer = setTimeout(() => { if (wanted && socket && !socket.connected) socket.connect(); }, delay);
}

function wire(s) {
  s.onAny((event, payload) => dispatch(event, payload));
  // `reconnect` lets views refetch what they may have missed while offline (not on the first connect).
  s.on('connect', () => { retries = 0; dispatch('_status', { online: true, reconnect: everConnected }); everConnected = true; });
  s.on('disconnect', () => dispatch('_status', { online: false }));
  // Middleware rejections (e.g. an expired token) stop auto-reconnect; retry with a fresh token.
  s.on('connect_error', (err) => {
    console.warn('[realtime] connect error:', err?.message);
    dispatch('_status', { online: false });
    scheduleManualReconnect();
  });
}

/** Connect once per session. The auth callback runs on every (re)connect, so tokens stay fresh. */
export async function connect() {
  wanted = true;
  if (socket) return socket;
  if (connecting) return connecting;
  connecting = (async () => {
    try {
      const io = await loadIo();
      if (!wanted) return null;
      socket = io({
        path: '/socket.io',
        auth: (cb) => { getToken().then((token) => cb({ token: token || '' })).catch(() => cb({ token: '' })); },
        reconnectionDelayMax: 10000,
      });
      wire(socket);
      return socket;
    } catch (e) {
      console.warn('[realtime] unavailable:', e.message);
      return null;
    } finally {
      connecting = null;
    }
  })();
  return connecting;
}

export function disconnect() {
  wanted = false;
  clearTimeout(retryTimer);
  if (socket) { socket.offAny(); socket.removeAllListeners(); socket.disconnect(); }
  socket = null;
  retries = 0;
  everConnected = false;
}

export const isConnected = () => Boolean(socket && socket.connected);

/** Fire-and-forget emit; volatile events (typing) are dropped while offline instead of queued. */
export function emit(event, data, { volatile = false } = {}) {
  if (!socket) return;
  if (volatile) socket.volatile.emit(event, data);
  else socket.emit(event, data);
}
/** Emit with an acknowledgement; resolves null on timeout/offline. */
export function request(event, data, timeoutMs = 4000) {
  return new Promise((resolve) => {
    if (!socket || !socket.connected) { resolve(null); return; }
    socket.timeout(timeoutMs).emit(event, data, (err, res) => resolve(err ? null : res));
  });
}
