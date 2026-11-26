import webpush from 'web-push';
import { env } from '../config/env.js';
import User from '../models/User.js';

// Web push (VAPID). Optional: with no keys configured every call is a no-op.
const GONE_STATUSES = [404, 410];
const PUSH_TTL_SECONDS = 60 * 60;
const PUSH_URL_MAX = 2048;
// Only real browser push services: the server POSTs to this URL, so anything else would be SSRF.
export const PUSH_HOST_SUFFIXES = Object.freeze(['fcm.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com', 'push.apple.com', 'web.push.apple.com']);

/** https URL on an allowed push service host (exact host or a subdomain of it). */
export function isAllowedPushEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > PUSH_URL_MAX) return false;
  try {
    const u = new URL(endpoint);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    return PUSH_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  } catch {
    return false;
  }
}


let configured = null;

export function isPushConfigured() {
  if (configured !== null) return configured;
  const { publicKey, privateKey, subject } = env.vapid;
  configured = false;
  if (publicKey && privateKey) {
    try {
      webpush.setVapidDetails(subject, publicKey, privateKey);
      configured = true;
    } catch (err) {
      console.error('[push] invalid VAPID configuration:', err.message);
    }
  }
  return configured;
}

export const publicVapidKey = () => (isPushConfigured() ? env.vapid.publicKey : '');

async function sendOne(userId, sub, body) {
  try {
    await webpush.sendNotification(sub, body, { TTL: PUSH_TTL_SECONDS });
  } catch (err) {
    if (GONE_STATUSES.includes(err.statusCode)) {
      await User.updateOne({ _id: userId }, { $pull: { pushSubscriptions: { endpoint: sub.endpoint } } });
      return;
    }
    console.warn('[push] send failed:', err.statusCode || err.message);
  }
}

/** Send a push payload to every subscription of a user (lean user with pushSubscriptions). */
export async function sendPush(user, payload) {
  const subs = (user?.pushSubscriptions || []).filter((s) => isAllowedPushEndpoint(s.endpoint));
  if (!isPushConfigured() || subs.length === 0) return;
  const body = JSON.stringify(payload);
  await Promise.all(subs.map((s) => sendOne(user._id, { endpoint: s.endpoint, keys: s.keys }, body)));
}
