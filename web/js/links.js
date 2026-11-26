// Notification links and text arrive from the server, the socket and web push: treat them as
// untrusted. Keep these rules in sync with the copies in /app/sw.js (a classic worker cannot
// import this module).

// In-app route ("/messages/<id>") or the same route in its full hash form ("/app/#/messages/<id>").
const ROUTE_RX = /^\/[A-Za-z0-9/_-]*$/;
const HASH_FORM_RX = /^\/app\/#(\/[A-Za-z0-9/_-]*)$/;
const MAX_LINK_LENGTH = 200;
// Server links that predate the web routes.
const LEGACY_PREFIXES = [['/channels/', '/announcements/']];

/** A validated in-app route for a notification link, or null. */
export function safeLink(link) {
  if (typeof link !== 'string' || link.length > MAX_LINK_LENGTH) return null;
  const hashForm = HASH_FORM_RX.exec(link);
  const path = hashForm ? hashForm[1] : link;
  if (!ROUTE_RX.test(path) || path.startsWith('//')) return null;
  const legacy = LEGACY_PREFIXES.find(([from]) => path.startsWith(from));
  return legacy ? legacy[1] + path.slice(legacy[0].length) : path;
}

export const NOTIFICATION_TEXT_MAX = 120;
// C0/C1 controls, zero-width and bidi override/isolate characters (used to spoof text direction).
const UNSAFE_CHARS_RX = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;

/** Single-line, length-capped text safe to show in a banner or an OS notification. */
export function cleanText(value, max = NOTIFICATION_TEXT_MAX) {
  if (typeof value !== 'string') return '';
  const chars = Array.from(value.replace(UNSAFE_CHARS_RX, ' ').replace(/\s+/g, ' ').trim());
  return chars.length > max ? chars.slice(0, max - 1).join('').trimEnd() + '…' : chars.join('');
}

const SAFETY_TYPES = ['safety', 'moderation'];
const GENERIC_TITLES = { message: 'New message', group: 'New group message', announcement: 'New announcement' };
export const GENERIC_BODY = 'Open Saphron Sua to read it.';

/**
 * What a notification may show outside the page (OS notification, possibly on a lock screen).
 * Safety alerts never name the student; with previews off only a generic line is shown.
 * @returns {{ title: string, body: string }}
 */
export function systemNotificationText(n, { preview = true } = {}) {
  if (SAFETY_TYPES.includes(n?.type)) return { title: 'Safety alert', body: 'Open Saphron Sua to review it.' };
  const body = preview ? cleanText(n?.body) : '';
  if (!body) return { title: GENERIC_TITLES[n?.type] || 'New notification', body: GENERIC_BODY };
  return { title: cleanText(n?.title) || 'Saphron Sua', body };
}

/** In-app banner text: titles stay, bodies follow the preview setting, safety stays generic. */
export function bannerText(n, { preview = true } = {}) {
  if (SAFETY_TYPES.includes(n?.type)) return { title: 'Safety alert', body: 'Tap to review it.' };
  return { title: cleanText(n?.title) || 'New notification', body: preview ? cleanText(n?.body) : '' };
}
