// Tiny DOM + UX helpers (no framework).
// `el()` never parses markup: text goes through textContent, icons through the `icon` key
// (names from the ICONS map only), and URL/handler attributes are checked before they are set.

const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'poster', 'cite', 'background', 'xlink:href']);
const BLOCKED_ATTRS = new Set(['srcdoc']);
const URL_SCHEME_RX = /^([a-z][a-z0-9+.-]*):/i;
const SAFE_DATA_IMAGE_RX = /^data:image\/(png|jpe?g|gif|webp|avif);/i;
// Browsers ignore ASCII whitespace/control characters inside a URL scheme ("java\tscript:").
const URL_IGNORED_CHARS_RX = /[\u0000-\u0020\u007f-\u009f]/g;

/** True for relative URLs, "#..." and http(s); data:image/* only for `src`. */
export function isSafeUrl(value, attr = 'href') {
  const v = String(value).replace(URL_IGNORED_CHARS_RX, '');
  const scheme = URL_SCHEME_RX.exec(v);
  if (!scheme) return true;
  if (/^https?$/i.test(scheme[1])) return true;
  return attr === 'src' && SAFE_DATA_IMAGE_RX.test(v);
}

function setAttr(node, k, v) {
  const name = k.toLowerCase();
  if (name.startsWith('on') || BLOCKED_ATTRS.has(name)) { console.warn('[ui] blocked attribute', k); return; }
  if (URL_ATTRS.has(name) && !isSafeUrl(v, name)) { console.warn('[ui] blocked unsafe URL in', k); return; }
  node.setAttribute(k, v === true ? '' : String(v));
}

function applyAttr(node, k, v) {
  if (k === 'class') node.className = v;
  else if (k === 'text') node.textContent = v;
  else if (k === 'style') node.style.cssText = v;
  else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
  else if (k === 'dataset') Object.assign(node.dataset, v);
  else if (k === 'value' && 'value' in node) node.value = v;
  else if (k === 'checked' || k === 'selected' || k === 'disabled') { node[k] = Boolean(v); if (v) node.setAttribute(k, ''); }
  else setAttr(node, k, v);
}

/**
 * Create an element. attrs: class, text, style (cssText), dataset, on<event> (functions only),
 * icon ('name' or ['name', size]; prepended before text/children), plus plain attributes.
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  let iconSpec = null;
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'html') throw new TypeError('el(): raw HTML is not supported; use text, icon or child nodes');
    if (v == null || v === false) continue;
    if (k === 'icon') iconSpec = v;
    else applyAttr(node, k, v);
  }
  (Array.isArray(children) ? children : [children]).forEach((c) => {
    if (c == null || c === false) return;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  });
  if (iconSpec) {
    const [name, size] = Array.isArray(iconSpec) ? iconSpec : [iconSpec];
    const svg = iconNode(name, size);
    if (svg) node.insertBefore(svg, node.firstChild);
  }
  return node;
}
export const clear = (n) => { while (n.firstChild) n.removeChild(n.firstChild); };
export const initials = (name = '?') => (name || '?').trim().split(/\s+/).map((w) => (w.match(/[\p{L}\p{N}]/u) || [''])[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || '?';

// Remote avatars are only loaded from the identity providers' photo hosts (also in the CSP img-src);
// anything else falls back to initials so a profile cannot make viewers fetch an arbitrary URL.
const AVATAR_HOSTS = new Set(['lh3.googleusercontent.com', 'graph.microsoft.com']);
export function safeAvatarUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && AVATAR_HOSTS.has(u.hostname) && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}

export function avatar(name, size = 40, photoURL = null) {
  const px = Number(size) || 40;
  const box = `width:${px}px;height:${px}px;font-size:${px * 0.38}px`;
  const src = safeAvatarUrl(photoURL);
  const fallback = () => el('div', { class: 'avatar', 'aria-hidden': 'true', style: box, text: initials(name) });
  if (!src) return fallback();
  const img = el('img', { class: 'avatar', src, alt: '', 'aria-hidden': 'true', referrerpolicy: 'no-referrer', loading: 'lazy', decoding: 'async', width: String(px), height: String(px), style: box });
  img.addEventListener('error', () => img.replaceWith(fallback()), { once: true });
  return img;
}

/** Icon + text label as nodes. */
export function iconLabel(ic, label, size = 16) {
  return [el('span', { class: 'ic', 'aria-hidden': 'true', icon: [ic, size] }), el('span', { text: label })];
}

// ---------- view lifecycle ----------
// Views register teardown work (socket subscriptions, timers) against a node.
// app.js calls runUnmount() before mounting the next view.
const teardowns = new Map();
const updaters = new WeakMap();
export function onUnmount(node, fn) {
  const list = teardowns.get(node) || [];
  teardowns.set(node, [...list, fn]);
}
export function runUnmount(root) {
  for (const [node, fns] of [...teardowns]) {
    if (node.isConnected && !(root && root.contains(node))) continue;
    teardowns.delete(node);
    fns.forEach((fn) => { try { fn(); } catch (e) { console.error('[unmount] teardown failed', e); } });
  }
}
/** Lets a view handle a param change in place (e.g. switching threads) instead of re-rendering. */
export const setUpdater = (node, fn) => updaters.set(node, fn);
export const getUpdater = (node) => (node ? updaters.get(node) : undefined);

// ---------- feedback ----------
export function toast(message, kind) {
  const root = document.getElementById('toast-root');
  root.className = 'toast-root';
  const t = el('div', { class: 'toast' + (kind === 'err' ? ' toast--err' : ''), role: kind === 'err' ? 'alert' : 'status', text: message });
  root.appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; setTimeout(() => t.remove(), 300); }, 2600);
}
export const errorBox = (message) => el('div', { class: 'error-box', role: 'alert', text: message || 'Something went wrong.' });

let modalSeq = 0;
export function modal({ title, body, footer, size, onClose }) {
  const root = document.getElementById('modal-root');
  const opener = document.activeElement;
  const titleId = 'modal-title-' + (++modalSeq);
  const esc = (e) => { if (e.key === 'Escape') close(); };
  function close() {
    document.removeEventListener('keydown', esc);
    clear(root);
    if (onClose) onClose();
    if (opener && opener.focus) opener.focus();
  }
  const box = el('div', { class: 'modal' + (size ? ' modal--' + size : ''), role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId }, [
    el('div', { class: 'modal__head' }, [
      el('h3', { id: titleId, text: title }),
      el('button', { class: 'iconbtn', 'aria-label': 'Close', icon: 'x', onclick: close }),
    ]),
    el('div', { class: 'modal__body' }, body),
    footer ? el('div', { class: 'modal__foot' }, footer) : null,
  ]);
  const scrim = el('div', { class: 'modal-scrim' + (size === 'drawer' ? ' modal-scrim--drawer' : ''), onclick: (e) => { if (e.target === scrim) close(); } }, box);
  document.addEventListener('keydown', esc);
  clear(root); root.appendChild(scrim);
  const first = box.querySelector('.modal__body input, .modal__body select, .modal__body textarea, .modal__body button');
  (first || box.querySelector('button')).focus();
  return { close, box };
}

export function spinner(label = 'Loading') {
  return el('div', { class: 'center-load', role: 'status' }, [el('div', { class: 'spinner', 'aria-hidden': 'true' }), el('div', { text: label })]);
}
export function empty(title, sub) {
  return el('div', { class: 'empty' }, [el('b', { text: title }), sub ? el('div', { text: sub }) : null]);
}
export function timeago(d) {
  const s = (Date.now() - new Date(d).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  if (s < 604800) return Math.floor(s / 86400) + 'd ago';
  return new Date(d).toLocaleDateString();
}

// ---------- form bits ----------
export function field(label, control, hint) {
  return el('label', { class: 'field' }, [el('span', { class: 'field__label', text: label }), control, hint ? el('small', { class: 'helper', text: hint }) : null]);
}
/** Accessible switch (a styled checkbox with role="switch"). */
export function switchEl({ checked, disabled, onchange, label }) {
  const input = el('input', { type: 'checkbox', role: 'switch', class: 'switch__input', checked, disabled, 'aria-label': label });
  if (onchange) input.addEventListener('change', () => onchange(input.checked, input));
  return el('span', { class: 'switch' + (disabled ? ' is-disabled' : '') }, [input, el('span', { class: 'switch__track', 'aria-hidden': 'true' })]);
}
/** Segmented tabs. items: [[value, label]]. */
export function tabs(items, active, onSelect) {
  const bar = el('div', { class: 'tabs', role: 'tablist' });
  items.forEach(([value, label]) => {
    const b = el('button', { class: 'tab' + (value === active ? ' active' : ''), role: 'tab', 'aria-selected': String(value === active), text: label });
    b.addEventListener('click', () => {
      [...bar.children].forEach((c) => { c.classList.remove('active'); c.setAttribute('aria-selected', 'false'); });
      b.classList.add('active'); b.setAttribute('aria-selected', 'true');
      onSelect(value);
    });
    bar.appendChild(b);
  });
  return bar;
}
export function pageHead(title, sub, actions) {
  return el('div', { class: 'page-head' }, [
    el('div', {}, [el('h1', { class: 'display', text: title }), sub ? el('p', { text: sub }) : null]),
    actions ? el('div', { class: 'page-head__actions' }, actions) : null,
  ]);
}

// Minimal inline icon set (stroke, currentColor). Keeps us framework-free.
const ICONS = {
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
  ticket: '<path d="M4 8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2 2 2 0 0 0 0 4 2 2 0 0 1-2 2H6a2 2 0 0 1-2-2 2 2 0 0 0 0-4z"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  clipboard: '<rect x="4" y="4" width="16" height="18" rx="2"/><path d="M9 4h6v3H9z"/>',
  award: '<circle cx="12" cy="8" r="5"/><path d="M8.5 12l-1.5 8 5-3 5 3-1.5-8"/>',
  bell: '<path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
  bellOff: '<path d="M13.7 21a2 2 0 0 1-3.4 0M18.6 13A17 17 0 0 1 18 8M6.3 6.3A6 6 0 0 0 6 8c0 7-3 9-3 9h14M18 8a6 6 0 0 0-9.3-5M2 2l20 20"/>',
  users: '<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3.5-6 7-6s7 2 7 6"/><path d="M17 6a3.5 3.5 0 0 1 0 6"/>',
  userPlus: '<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3.5-6 7-6s7 2 7 6M19 8v6M16 11h6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  send: '<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/>',
  megaphone: '<path d="M3 11v2a1 1 0 0 0 1 1h2l4 4V6L6 10H4a1 1 0 0 0-1 1z"/><path d="M14 8a4 4 0 0 1 0 8"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M5 21h14"/>',
  upload: '<path d="M12 21V9M7 14l5-5 5 5"/><path d="M5 3h14"/>',
  pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  back: '<path d="M15 18l-6-6 6-6"/>',
  next: '<path d="M9 18l6-6-6-6"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  trophy: '<path d="M8 21h8M12 17v4M7 4h10v4a5 5 0 0 1-10 0z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  building: '<path d="M3 21h18M5 21V5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v16M19 21V9a1 1 0 0 0-1-1h-3"/><path d="M8 8h.01M8 12h.01M11 8h.01M11 12h.01"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8z"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  flag: '<path d="M4 22V4M4 4h13l-2 4 2 4H4"/>',
  link: '<path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
};
const ICON_MIN_PX = 8;
const ICON_MAX_PX = 64;
const iconPx = (size) => Math.min(ICON_MAX_PX, Math.max(ICON_MIN_PX, Math.round(Number(size) || 18)));
const hasIcon = (name) => typeof name === 'string' && Object.prototype.hasOwnProperty.call(ICONS, name);

/** SVG markup for a known icon (static map only; unknown names render an empty svg). */
export function icon(name, size = 18) {
  const px = iconPx(size);
  return `<svg width="${px}" height="${px}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${hasIcon(name) ? ICONS[name] : ''}</svg>`;
}

/** The icon as an SVG element (parsed from the static ICONS map only); null for unknown names. */
export function iconNode(name, size = 18) {
  if (!hasIcon(name)) { console.warn('[ui] unknown icon', name); return null; }
  const t = document.createElement('template');
  t.innerHTML = icon(name, size);
  return t.content.firstElementChild;
}

/** Replace a node's content with an icon (e.g. toggling a button's glyph). */
export function setIcon(node, name, size) {
  const svg = iconNode(name, size);
  node.replaceChildren(...(svg ? [svg] : []));
}
