import webpush from 'web-push';
import { env } from '../config/env.js';
import User from '../models/User.js';

// Web push (VAPID). Optional: with no keys configured every call is a no-op.
const GONE_STATUSES = [404, 410];
const PUSH_TTL_SECONDS = 60 * 60;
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
  const subs = user?.pushSubscriptions || [];
  if (!isPushConfigured() || subs.length === 0) return;
  const body = JSON.stringify(payload);
  await Promise.all(subs.map((s) => sendOne(user._id, { endpoint: s.endpoint, keys: s.keys }, body)));
}
