import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import Notification from '../models/Notification.js';
import User from '../models/User.js';
import { publicVapidKey } from '../utils/push.js';
import { assertId } from '../utils/validate.js';

// GET /api/notifications
export const listNotifications = asyncHandler(async (req, res) => {
  const { unread } = req.query;
  const filter = { recipient: req.user._id };
  if (unread === 'true') filter.read = false;
  const [items, unreadCount] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).limit(100).lean(),
    Notification.countDocuments({ recipient: req.user._id, read: false }),
  ]);
  res.json({ notifications: items, unreadCount });
});

// POST /api/notifications/:id/read
export const markRead = asyncHandler(async (req, res) => {
  const n = await Notification.findOneAndUpdate(
    { _id: assertId(req.params.id, 'notification id'), recipient: req.user._id },
    { read: true },
    { new: true }
  );
  if (!n) throw httpError(404, 'Notification not found.');
  res.json({ notification: n });
});

// POST /api/notifications/read-all
export const markAllRead = asyncHandler(async (req, res) => {
  await Notification.updateMany({ recipient: req.user._id, read: false }, { read: true });
  res.json({ ok: true });
});

// ---- Web push ----
const PUSH_SUBSCRIPTIONS_MAX = 10;
const URL_MAX = 2048;
const KEY_MAX = 512;

function parseSubscription(sub) {
  const ok = sub && typeof sub === 'object'
    && typeof sub.endpoint === 'string' && /^https:\/\//.test(sub.endpoint) && sub.endpoint.length <= URL_MAX
    && typeof sub.keys?.p256dh === 'string' && sub.keys.p256dh.length <= KEY_MAX
    && typeof sub.keys?.auth === 'string' && sub.keys.auth.length <= KEY_MAX;
  if (!ok) throw httpError(400, 'subscription must be a PushSubscription JSON with an https endpoint and keys.');
  return { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, createdAt: new Date() };
}

// GET /api/notifications/push/key
export const getPushKey = (_req, res) => {
  res.json({ publicKey: publicVapidKey() });
};

// POST /api/notifications/push/subscribe { subscription }
export const subscribePush = asyncHandler(async (req, res) => {
  const sub = parseSubscription(req.body?.subscription);
  const others = (req.user.pushSubscriptions || []).filter((s) => s.endpoint !== sub.endpoint);
  const next = [...others.map((s) => (s.toObject ? s.toObject() : s)), sub].slice(-PUSH_SUBSCRIPTIONS_MAX);
  await User.updateOne({ _id: req.user._id }, { $set: { pushSubscriptions: next } });
  res.json({ ok: true });
});

// POST /api/notifications/push/unsubscribe { endpoint }
export const unsubscribePush = asyncHandler(async (req, res) => {
  const { endpoint } = req.body || {};
  if (typeof endpoint !== 'string' || !endpoint || endpoint.length > URL_MAX) throw httpError(400, 'endpoint is required.');
  await User.updateOne({ _id: req.user._id }, { $pull: { pushSubscriptions: { endpoint } } });
  res.json({ ok: true });
});
