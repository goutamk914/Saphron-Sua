import rateLimit from 'express-rate-limit';
import { env } from '../config/env.js';
import { sha256Hex } from '../utils/crypto.js';

// All limiters are in-memory (single Render instance). Limits are read per request from
// a settable config so tests can boot apps with small or huge limits.
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const DEFAULT_LIMITS = Object.freeze({
  ip: env.rateLimitMax, // per IP per minute on /api (schools share NAT addresses)
  user: env.userRateLimitMax, // per signed-in user per minute
  authFailures: 30, // failed /api/auth/* requests per IP per minute
  sensitive: 30, // approvals, deletion requests, admin user writes per user per minute
  uploads: 20, // per user per hour
  imports: 10, // onboarding/roster imports per admin per hour
  cspReports: 60, // per IP per minute
  sendMessage: 30, // per user per minute
  sendMessageDaily: 500, // per user per day
  startConversation: 20, // per user per hour
  recipientSearch: 30, // per user per minute
  pushSubscribe: 10, // per user per day
  parentCodeFailures: 10, // wrong parent access codes per user per hour
  parentCodeFailuresIp: 50, // wrong parent access codes per IP per hour (many accounts, one attacker)
  handshakes: 30, // Socket.IO handshakes per IP per minute
  contactRequests: 20, // contact requests a general account may send per day
  contactReports: 10, // reports a general account may file per day
});

let limits = { ...DEFAULT_LIMITS };

/** Override limits (createApp options / tests). Unknown keys are ignored. */
export function setLimits(overrides = {}) {
  limits = { ...DEFAULT_LIMITS, ...Object.fromEntries(Object.entries(overrides).filter(([k]) => k in DEFAULT_LIMITS)) };
}
export const getLimits = () => limits;

/** Per-user key: the signed-in user, else the verified token's uid, else the client IP. */
export function userKey(req) {
  if (req.user?._id) return `u:${req.user._id}`;
  if (req.authIdentity?.uid) return `t:${sha256Hex(req.authIdentity.uid)}`;
  return `ip:${req.ip}`;
}

function onLimited(req, res, _next, options) {
  console.warn(`[rate-limit] 429 ${options.name} ${req.method} ${req.baseUrl || ''}${req.path} key=${String(options.keyGenerator(req)).slice(0, 18)}`);
  res.setHeader('Cache-Control', 'no-store');
  res.status(429).json({ error: 'Too many requests. Please slow down and try again shortly.' });
}

/**
 * @param {string} name     key in the limits config
 * @param {number} windowMs window length
 * @param {{ byUser?: boolean, skipSuccessfulRequests?: boolean }} [opts]
 */
function makeLimiter(name, windowMs, { byUser = false, skipSuccessfulRequests = false } = {}) {
  const keyGenerator = byUser ? userKey : (req) => `ip:${req.ip}`;
  return rateLimit({
    windowMs,
    limit: () => limits[name],
    keyGenerator,
    skipSuccessfulRequests,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res, next, options) => onLimited(req, res, next, { ...options, name, keyGenerator }),
  });
}

/** Run a limiter at most once per request even if the middleware is mounted twice. */
function once(limiter, flag) {
  return (req, res, next) => {
    if (req[flag]) return next();
    req[flag] = true;
    return limiter(req, res, next);
  };
}

export const ipLimiter = makeLimiter('ip', MINUTE);
export const userLimiter = once(makeLimiter('user', MINUTE, { byUser: true }), '_userLimited');
export const authFailureLimiter = makeLimiter('authFailures', MINUTE, { skipSuccessfulRequests: true });
export const sensitiveLimiter = makeLimiter('sensitive', MINUTE, { byUser: true });
export const uploadLimiter = makeLimiter('uploads', HOUR, { byUser: true });
export const importLimiter = makeLimiter('imports', HOUR, { byUser: true });
export const cspReportLimiter = makeLimiter('cspReports', MINUTE);
export const sendMessageLimiters = [makeLimiter('sendMessage', MINUTE, { byUser: true }), makeLimiter('sendMessageDaily', DAY, { byUser: true })];
export const startConversationLimiter = makeLimiter('startConversation', HOUR, { byUser: true });
export const recipientSearchLimiter = makeLimiter('recipientSearch', MINUTE, { byUser: true });
export const pushSubscribeLimiter = makeLimiter('pushSubscribe', DAY, { byUser: true });
export const parentCodeFailureLimiter = makeLimiter('parentCodeFailures', HOUR, { byUser: true, skipSuccessfulRequests: true });
export const parentCodeIpFailureLimiter = makeLimiter('parentCodeFailuresIp', HOUR, { skipSuccessfulRequests: true });
export const contactRequestLimiter = makeLimiter('contactRequests', DAY, { byUser: true });
export const contactReportLimiter = makeLimiter('contactReports', DAY, { byUser: true });

// ---- Socket.IO handshake throttle (per client IP, fixed window, bounded memory) ----
const HANDSHAKE_TRACK_MAX = 10_000;
const handshakeHits = new Map(); // ip -> { count, resetAt }

/**
 * Client IP for a handshake using the same rule as Express "trust proxy = N":
 * walk N hops back from the socket address through X-Forwarded-For.
 */
export function clientIpFrom(address, forwardedFor, hops = env.trustProxy) {
  const chain = [address, ...String(forwardedFor || '').split(',').map((s) => s.trim()).filter(Boolean).reverse()];
  return chain[Math.min(Math.max(0, Number(hops) || 0), chain.length - 1)] || 'unknown';
}

/** @returns {boolean} true when this handshake is allowed */
export function takeHandshake(ip, now = Date.now()) {
  const hit = handshakeHits.get(ip);
  if (!hit || hit.resetAt <= now) {
    if (handshakeHits.size >= HANDSHAKE_TRACK_MAX) handshakeHits.clear();
    handshakeHits.set(ip, { count: 1, resetAt: now + MINUTE });
    return true;
  }
  hit.count += 1;
  return hit.count <= limits.handshakes;
}

export const resetHandshakes = () => handshakeHits.clear();
