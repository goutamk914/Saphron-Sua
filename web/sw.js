/* Saphron Sua service worker (scope /app/): web push + notification clicks. */
const APP_PATH = '/app/';
const ICON = '/app/assets/favicon.png';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

function readPayload(event) {
  if (!event.data) return {};
  try { return event.data.json(); } catch { return { body: event.data.text() }; }
}
const safeLink = (link) => (typeof link === 'string' && link.startsWith('/') ? link : '/');

self.addEventListener('push', (event) => {
  const data = readPayload(event);
  const n = data.notification || data;
  const title = n.title || 'Saphron Sua';
  event.waitUntil(self.registration.showNotification(title, {
    body: n.body || '',
    icon: ICON,
    badge: ICON,
    tag: n._id || n.tag || undefined,
    data: { link: safeLink(n.link) },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const link = safeLink(event.notification.data && event.notification.data.link);
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = all.find((c) => new URL(c.url).pathname.startsWith(APP_PATH));
    if (open) {
      await open.focus();
      open.postMessage({ type: 'navigate', link });
      return;
    }
    await self.clients.openWindow(APP_PATH + '#' + link);
  })());
});
