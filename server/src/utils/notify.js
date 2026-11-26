import Notification from '../models/Notification.js';
import User from '../models/User.js';
import { env } from '../config/env.js';
import { loadSchoolFor } from '../services/orgContext.js';
import { effectiveSettings } from './settings.js';
import { isQuietHours } from './quietHours.js';
import { emitToUsers, isOnline } from '../realtime/bus.js';
import { sendPush } from './push.js';
import { sendMail } from './mailer.js';
import { runInBackground } from './background.js';
import { mapLimit } from './concurrency.js';

// Fan-out is bounded: a school-wide announcement must not fire thousands of DB/SMTP calls at once.
export const NOTIFY_CONCURRENCY = 5;

// notification type -> settings toggle suffix ("notifications.<x>") and gated feature.
const TYPE_MAP = Object.freeze({
  message: { toggle: 'messages', feature: 'messages' },
  group: { toggle: 'groups', feature: 'messages' },
  announcement: { toggle: 'announcements', feature: 'announcements' },
  ticket: { toggle: 'tickets', feature: 'tickets' },
  event: { toggle: 'events', feature: 'events' },
  survey: { toggle: 'surveys', feature: 'surveys' },
  reward: { toggle: 'rewards', feature: 'rewards' },
  document: { toggle: 'documents', feature: 'documents' },
  safety: { toggle: 'safety', feature: null },
  moderation: { toggle: 'safety', feature: null },
  account: { toggle: 'account', feature: null },
});
const ALWAYS_RECORDED = ['safety', 'moderation', 'account'];
const USER_FIELDS = 'email displayName role school settings parentControls pushSubscriptions isActive';

export const appLink = (link = '') => `${env.appUrl}/app/#${link.startsWith('/') ? link : `/${link}`}`;

/** Pure: compute delivery flags for one notification. */
export function deliveryFlags(values, type, { now = new Date(), timeZone } = {}) {
  const toggleOn = values[`notifications.${TYPE_MAP[type]?.toggle}`] !== false;
  const quiet = isQuietHours(values, now, timeZone);
  const live = toggleOn && !quiet;
  return {
    banner: live && values['delivery.banner'] !== false,
    sound: live && values['delivery.sound'] !== false,
    desktop: live && values['delivery.desktop'] !== false,
    preview: values['delivery.preview'] !== false,
    email: values['delivery.email'] === true,
  };
}

function shouldRecord(type, eff) {
  if (ALWAYS_RECORDED.includes(type)) return true;
  const map = TYPE_MAP[type];
  if (!map) return true;
  if (eff.values[`notifications.${map.toggle}`] === false) return false;
  return !(map.feature && eff.disabled.includes(map.feature));
}

function defaultEmail(payload, preview) {
  const body = preview ? payload.body : '';
  return {
    subject: payload.title,
    text: [payload.title, body, `Open Saphron Sua: ${appLink(payload.link)}`].filter(Boolean).join('\n\n'),
  };
}

function fanOut(user, notification, delivery, opts) {
  // opts.livePreview: text shown live to this recipient only (never stored).
  const liveBody = opts.livePreview ?? notification.body;
  const shown = { ...notification, body: delivery.preview ? liveBody : '' };
  const { email: _ignored, ...socketDelivery } = delivery;
  emitToUsers([user._id], 'notification:new', { notification: shown, delivery: socketDelivery });
  if (delivery.desktop && !isOnline(user._id)) {
    runInBackground('push', () => sendPush(user, { title: shown.title, body: shown.body, link: shown.link, type: shown.type }));
  }
  if (!opts.suppressEmail && (opts.forceEmail || delivery.email)) {
    const mail = opts.email || defaultEmail(notification, delivery.preview);
    runInBackground('email', () => sendMail({ to: user.email, ...mail }));
  }
}

/**
 * Create an in-app notification honoring the recipient's effective settings,
 * then fan out realtime / web push / email.
 * opts: { email?: { subject, text, html }, forceEmail?: boolean, suppressEmail?: boolean,
 *         livePreview?: string (socket/push only, never stored), school?: object }
 */
export async function notify(recipientId, { type, title, body = '', link = '', refModel, refId }, opts = {}) {
  try {
    const user = await User.findById(recipientId).select(USER_FIELDS).lean();
    if (!user || user.isActive === false) return null;
    const school = opts.school === undefined ? await loadSchoolFor(user) : opts.school;
    const eff = effectiveSettings(user, school);
    if (!shouldRecord(type, eff)) return null;
    const doc = await Notification.create({ recipient: user._id, type, title, body, link, refModel, refId });
    const delivery = deliveryFlags(eff.values, type, { timeZone: school?.timezone });
    fanOut(user, doc.toObject(), delivery, opts);
    return doc;
  } catch (err) {
    console.warn('[notify] failed:', err.name);
    return null;
  }
}

export async function notifyMany(recipientIds, payload, opts = {}) {
  const ids = [...new Set((recipientIds || []).map(String))];
  return mapLimit(ids, NOTIFY_CONCURRENCY, (id) => notify(id, payload, opts));
}
