// Service worker registration, system notifications and web-push subscription.
import { api } from './api.js';

const SW_URL = '/app/sw.js';
const SW_SCOPE = '/app/';
const ICON = '/app/assets/favicon.png';

export const pushSupported = () => 'serviceWorker' in navigator && 'Notification' in window;

export async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register(SW_URL, { scope: SW_SCOPE });
  } catch (e) {
    console.warn('[push] service worker registration failed:', e.message);
    return null;
  }
}

/** Shows an OS notification through the service worker (works while the tab is hidden). */
export async function showSystemNotification({ title, body, link, tag }) {
  if (!pushSupported() || Notification.permission !== 'granted') return false;
  try {
    const reg = (await navigator.serviceWorker.getRegistration(SW_SCOPE)) || (await registerServiceWorker());
    if (!reg) return false;
    await reg.showNotification(title || 'Saphron Sua', { body: body || '', icon: ICON, badge: ICON, tag, data: { link: link || '/' } });
    return true;
  } catch (e) {
    console.warn('[push] could not show notification:', e.message);
    return false;
  }
}

function urlBase64ToUint8Array(base64) {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function subscribeToPush(reg) {
  const { publicKey } = await api.get('/notifications/push/key').catch(() => ({ publicKey: '' }));
  if (!publicKey || !('PushManager' in window)) return false;
  const existing = await reg.pushManager.getSubscription();
  const sub = existing || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
  await api.post('/notifications/push/subscribe', { subscription: sub.toJSON() });
  return true;
}

/**
 * Asks for notification permission and, when the server has VAPID keys, subscribes to web push.
 * @returns {Promise<{ ok: boolean, push: boolean, message: string }>}
 */
export async function enableDesktopNotifications() {
  if (!pushSupported()) return { ok: false, push: false, message: 'This browser does not support desktop notifications.' };
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return { ok: false, push: false, message: 'Notifications are blocked. Allow them in your browser settings.' };
  const reg = await registerServiceWorker();
  if (!reg) return { ok: true, push: false, message: 'Desktop notifications are on while Saphron Sua is open.' };
  try {
    const push = await subscribeToPush(await navigator.serviceWorker.ready);
    return { ok: true, push, message: push ? 'Desktop notifications are on, even when Saphron Sua is closed.' : 'Desktop notifications are on while Saphron Sua is open.' };
  } catch (e) {
    return { ok: true, push: false, message: 'Notifications are on, but push could not be set up: ' + e.message };
  }
}

/** Best-effort: stop pushes to this browser (call before signing out). */
export async function unsubscribePush() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration(SW_SCOPE);
    const sub = await reg?.pushManager?.getSubscription();
    if (!sub) return;
    await api.post('/notifications/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe();
  } catch (e) {
    console.warn('[push] unsubscribe failed:', e.message);
  }
}

/** Notification clicks from the service worker ask an open tab to navigate. */
export function listenForWorkerNavigation(navigate) {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', (e) => {
    const link = e.data && e.data.type === 'navigate' ? e.data.link : null;
    if (typeof link === 'string' && link.startsWith('/')) navigate(link);
  });
}
