/* Saphron Sua service worker (scope /app/): web push + notification clicks.
 * Push payloads are untrusted: links are validated, text is cleaned and capped, safety alerts
 * never show a student's name, and previews-off pushes (empty body) show a generic line.
 * Keep the rules below in sync with js/links.js (a classic worker cannot import ES modules). */
const APP_PATH = '/app/';
const ICON = '/app/assets/favicon.png';
const ROUTE_RX = /^\/[A-Za-z0-9/_-]*$/;
const HASH_FORM_RX = /^\/app\/#(\/[A-Za-z0-9/_-]*)$/;
const MAX_LINK_LENGTH = 200;
const TEXT_MAX = 120;
const UNSAFE_CHARS_RX = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;
const SAFETY_TYPES = ['safety', 'moderation'];
const GENERIC_TITLES = { message: 'New message', group: 'New group message', announcement: 'New announcement' };
const GENERIC_BODY = 'Open Saphron Sua to read it.';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

function readPayload(event) {
  if (!event.data) return {};
  try { return event.data.json(); } catch { return {}; }
}

function safeLink(link) {
  if (typeof link !== 'string' || link.length > MAX_LINK_LENGTH) return '/';
  const hashForm = HASH_FORM_RX.exec(link);
  const path = hashForm ? hashForm[1] : link;
  if (!ROUTE_RX.test(path) || path.startsWith('//')) return '/';
  return path.startsWith('/channels/') ? '/announcements/' + path.slice('/channels/'.length) : path;
}

function cleanText(value) {
  if (typeof value !== 'string') return '';
  const chars = Array.from(value.replace(UNSAFE_CHARS_RX, ' ').replace(/\s+/g, ' ').trim());
  return chars.length > TEXT_MAX ? chars.slice(0, TEXT_MAX - 1).join('').trimEnd() + '…' : chars.join('');
}

function displayText(n) {
  if (SAFETY_TYPES.includes(n.type)) return { title: 'Safety alert', body: 'Open Saphron Sua to review it.' };
  const body = n.preview === false ? '' : cleanText(n.body);
  if (!body) return { title: GENERIC_TITLES[n.type] || 'New notification', body: GENERIC_BODY };
  return { title: cleanText(n.title) || 'Saphron Sua', body };
}

const safeTag = (tag) => (typeof tag === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(tag) ? tag : undefined);

self.addEventListener('push', (event) => {
  const data = readPayload(event);
  const n = (data && typeof data.notification === 'object' && data.notification) || data || {};
  const { title, body } = displayText(n);
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: ICON,
    badge: ICON,
    tag: safeTag(n._id) || safeTag(n.tag),
    data: { link: safeLink(n.link) },
  }));
});

const isAppClient = (client) => {
  try {
    const url = new URL(client.url);
    return url.origin === self.location.origin && url.pathname.startsWith(APP_PATH);
  } catch { return false; }
};

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const link = safeLink(event.notification.data && event.notification.data.link);
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = all.find(isAppClient);
    if (open) {
      await open.focus();
      open.postMessage({ type: 'navigate', link });
      return;
    }
    await self.clients.openWindow(APP_PATH + '#' + link);
  })());
});
