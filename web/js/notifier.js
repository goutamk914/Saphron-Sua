// iOS-style in-app notification banners, soft chime, system notifications and live badge counts.
import { on } from './realtime.js';
import { api, seg } from './api.js';
import { el } from './ui.js';
import { navigate, currentPath } from './router.js';
import { showSystemNotification } from './push.js';
import { safeLink, bannerText, systemNotificationText } from './links.js';

const BANNER_MS = 6000;
const MAX_BANNERS = 3;
const SWIPE_DISMISS_PX = 80;
const STAFF = ['teacher', 'admin'];

let me = null;
let offs = [];
let counts = { notifications: 0, messages: 0, safety: 0 };
const countSubs = new Set();

// ---------- counts ----------
export const getCounts = () => counts;
export function onCounts(fn) { countSubs.add(fn); fn(counts); return () => countSubs.delete(fn); }
function setCounts(patch) {
  counts = { ...counts, ...patch };
  countSubs.forEach((fn) => fn(counts));
}
const bump = (key) => setCounts({ [key]: (counts[key] || 0) + 1 });

/** Re-reads unread counts from the API (views call this after marking things read). */
export async function refreshCounts(which = ['notifications', 'messages', 'safety']) {
  const jobs = [];
  if (which.includes('notifications')) {
    jobs.push(api.get('/notifications?unread=true').then((d) => setCounts({ notifications: d.unreadCount || 0 })).catch(() => {}));
  }
  if (which.includes('messages')) {
    jobs.push(api.get('/messages/conversations').then(({ conversations = [] }) => {
      setCounts({ messages: conversations.reduce((n, c) => n + (c.muted ? 0 : c.unreadCount || 0), 0) });
    }).catch(() => {}));
  }
  if (which.includes('safety') && STAFF.includes(me?.role)) {
    jobs.push(api.get('/safety/alerts?status=open').then(({ alerts = [] }) => setCounts({ safety: alerts.length })).catch(() => {}));
  }
  await Promise.all(jobs);
}

// ---------- chime (WebAudio, no files) ----------
let audio = null;
function audioCtx() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audio) audio = new Ctx();
  return audio;
}
// Browsers only allow audio after a user gesture: unlock on the first interaction.
window.addEventListener('pointerdown', () => { const c = audioCtx(); if (c && c.state === 'suspended') c.resume(); }, { once: true });

export function chime() {
  const ctx = audioCtx();
  if (!ctx || ctx.state !== 'running') return;
  const t0 = ctx.currentTime;
  [[1318.5, 0], [1760, 0.11]].forEach(([freq, delay]) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0 + delay);
    gain.gain.exponentialRampToValueAtTime(0.08, t0 + delay + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + delay + 0.45);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0 + delay);
    osc.stop(t0 + delay + 0.5);
  });
}

// ---------- banners ----------
function bannerRoot() {
  let root = document.getElementById('banner-root');
  if (!root) {
    root = el('div', { id: 'banner-root', class: 'banner-root', 'aria-live': 'polite', 'aria-label': 'Notifications' });
    document.body.appendChild(root);
  }
  return root;
}

function dismiss(node) {
  if (!node.isConnected || node.classList.contains('is-leaving')) return;
  node.classList.add('is-leaving');
  setTimeout(() => node.remove(), 260);
}

function attachSwipe(node) {
  let startX = null;
  node.addEventListener('pointerdown', (e) => { startX = e.clientX; node.setPointerCapture(e.pointerId); });
  node.addEventListener('pointermove', (e) => {
    if (startX == null) return;
    const dx = Math.max(0, e.clientX - startX);
    node.style.transform = `translateX(${dx}px)`;
    node.style.opacity = String(Math.max(0.2, 1 - dx / 240));
  });
  node.addEventListener('pointerup', (e) => {
    const dx = startX == null ? 0 : e.clientX - startX;
    startX = null;
    if (dx > SWIPE_DISMISS_PX) { node.dataset.swiped = '1'; dismiss(node); return; }
    node.style.transform = ''; node.style.opacity = '';
  });
}

/** Shows a frosted-glass banner. Exported so other features can raise local banners too. */
export function showBanner({ title, body, link, onOpen }) {
  const root = bannerRoot();
  while (root.children.length >= MAX_BANNERS) root.firstElementChild.remove();
  const closeBtn = el('button', { class: 'banner__close', 'aria-label': 'Dismiss notification', icon: ['x', 14] });
  const node = el('div', { class: 'banner', role: 'status', tabindex: '0' }, [
    el('img', { class: 'banner__icon', src: 'assets/logo.webp', alt: '' }),
    el('div', { class: 'banner__main' }, [
      el('div', { class: 'banner__top' }, [el('span', { class: 'banner__app', text: 'Saphron Sua' }), el('span', { class: 'banner__time', text: 'now' })]),
      el('b', { class: 'banner__title', text: title || 'New notification' }),
      body ? el('div', { class: 'banner__body', text: body }) : null,
    ]),
    closeBtn,
  ]);
  const target = safeLink(link);
  const open = () => { if (node.dataset.swiped) return; dismiss(node); if (onOpen) onOpen(); if (target) navigate(target); };
  closeBtn.addEventListener('click', (e) => { e.stopPropagation(); dismiss(node); });
  node.addEventListener('click', open);
  node.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); if (e.key === 'Escape') dismiss(node); });
  attachSwipe(node);
  let timer = setTimeout(() => dismiss(node), BANNER_MS);
  node.addEventListener('mouseenter', () => clearTimeout(timer));
  node.addEventListener('mouseleave', () => { timer = setTimeout(() => dismiss(node), BANNER_MS / 2); });
  root.appendChild(node);
  return node;
}

// ---------- realtime handlers ----------
function handleNotification(payload) {
  const n = payload?.notification;
  if (!n) return;
  const delivery = { banner: true, sound: true, desktop: true, preview: true, ...(payload.delivery || {}) };
  bump('notifications');
  const link = safeLink(n.link);
  const viewingTarget = link && currentPath() === link && !document.hidden;
  if (viewingTarget) return;
  const markRead = () => api.post('/notifications/' + seg(n._id) + '/read').then(() => refreshCounts(['notifications'])).catch(() => {});
  if (document.hidden) {
    if (delivery.desktop) showSystemNotification({ ...systemNotificationText(n, delivery), link, tag: n._id });
    return;
  }
  if (delivery.banner) showBanner({ ...bannerText(n, delivery), link, onOpen: markRead });
  if (delivery.sound) chime();
}

function handleMessage(payload) {
  const senderId = payload?.message?.sender?._id || payload?.message?.sender;
  if (!payload || senderId === me?._id) return;
  const viewing = currentPath() === '/messages/' + payload.conversationId && !document.hidden;
  if (!viewing) bump('messages');
}

export function startNotifier(profile) {
  stopNotifier();
  me = profile;
  offs = [
    on('notification:new', handleNotification),
    on('message:new', handleMessage),
    on('safety:alert', () => { if (STAFF.includes(me?.role)) bump('safety'); }),
    on('_status', ({ reconnect }) => { if (reconnect) refreshCounts(); }),
  ];
  refreshCounts();
}
export function stopNotifier() {
  offs.forEach((off) => off());
  offs = [];
  me = null;
  setCounts({ notifications: 0, messages: 0, safety: 0 });
  document.getElementById('banner-root')?.replaceChildren();
}
