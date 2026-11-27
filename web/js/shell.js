// Persistent app shell: floating glass topbar + the glass nav wheel (top-centre).
// Built once per signed-in user and kept across route changes; only the content area swaps.
import { el, setIcon, avatar, iconLabel } from './ui.js';
import { navigate } from './router.js';
import { signOutEverywhere } from './signout.js';
import { toggleTheme, currentTheme } from './theme.js';
import { api } from './api.js';
import { navItemsFor, navRootFor } from './nav.js';
import { getSettings, onSettings, patchSettings } from './settingsStore.js';
import { onCounts, getCounts } from './notifier.js';

let shell = null;

const badgeText = (n) => (n > 99 ? '99+' : String(n));

// General accounts belong to no organization, so they never fetch or show the org chip.
const hasOrg = (profile) => profile.role !== 'member';

function brand(profile) {
  const orgName = el('span', { class: 'topbar__org', text: '' });
  let pending = false;
  const refresh = () => {
    if (!hasOrg(profile) || orgName.textContent || pending) return;
    pending = true;
    api.get('/auth/org')
      .then((d) => { if (d.org?.name) orgName.textContent = d.org.name; })
      .catch(() => {})
      .finally(() => { pending = false; });
  };
  refresh();
  const node = el('a', { href: '#/', class: 'topbar__brand', 'aria-label': 'Saphron Sua home' }, [
    el('span', { class: 'topbar__logo' }, el('img', { src: 'assets/logo.webp', alt: '' })),
    el('span', { class: 'topbar__names' }, [el('b', { text: 'Saphron Sua' }), orgName]),
  ]);
  return { node, refresh };
}

function themeButton() {
  const btn = el('button', { class: 'iconbtn topbar__theme', 'aria-label': 'Toggle dark mode' });
  const paint = () => { setIcon(btn, currentTheme() === 'dark' ? 'sun' : 'moon'); btn.title = currentTheme() === 'dark' ? 'Light mode' : 'Dark mode'; };
  btn.addEventListener('click', () => {
    const next = toggleTheme();
    paint();
    patchSettings({ 'appearance.theme': next }).catch((e) => console.warn('[theme] not saved:', e.message));
  });
  window.addEventListener('sua:theme', paint);
  paint();
  return { btn, off: () => window.removeEventListener('sua:theme', paint) };
}

function bellButton() {
  const badge = el('span', { class: 'badge-dot', hidden: true });
  const bell = el('a', { href: '#/notifications', class: 'iconbtn iconbtn--badge', 'aria-label': 'Notifications', icon: 'bell' }, []);
  bell.appendChild(badge);
  const update = (n) => {
    badge.hidden = !n;
    badge.textContent = n ? badgeText(n) : '';
    bell.setAttribute('aria-label', n ? `Notifications, ${n} unread` : 'Notifications');
  };
  return { bell, update };
}

function accountMenu(profile) {
  const panel = el('div', { class: 'usermenu__panel glass', hidden: true, role: 'menu' });
  const btn = el('button', { class: 'usermenu__btn', 'aria-label': 'Account menu', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, avatar(profile.displayName || '?', 34, profile.photoURL));
  const toggle = (force) => {
    const show = force === undefined ? panel.hidden : force;
    panel.hidden = !show;
    btn.setAttribute('aria-expanded', String(show));
    if (show) panel.querySelector('.usermenu__item')?.focus();
  };
  const item = (ic, label, onclick) => el('button', { class: 'usermenu__item', role: 'menuitem', onclick: () => { toggle(false); onclick(); } }, iconLabel(ic, label, 16));
  panel.append(
    el('div', { class: 'usermenu__head' }, [
      avatar(profile.displayName || '?', 40, profile.photoURL),
      el('div', { class: 'usermenu__who' }, [el('b', { text: profile.displayName || '' }), el('small', { class: 'helper', text: profile.email || '' })]),
    ]),
    el('div', { class: 'usermenu__role' }, [
      el('span', { class: 'chip chip--gold', text: profile.role }),
      profile.platformRole === 'owner' ? el('span', { class: 'chip chip--grape', text: 'Platform owner' }) : null,
    ]),
    el('hr', { class: 'divider' }),
    item('settings', 'Settings', () => navigate('/settings')),
    item('bell', 'Notifications', () => navigate('/notifications')),
    item('moon', 'Switch light / dark', () => { const next = toggleTheme(); patchSettings({ 'appearance.theme': next }).catch(() => {}); }),
    item('logout', 'Sign out', async () => { await signOutEverywhere(); navigate('/login'); }),
  );
  btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { toggle(false); btn.focus(); } });
  const outside = () => toggle(false);
  document.addEventListener('click', outside);
  const wrap = el('div', { class: 'usermenu', onclick: (e) => e.stopPropagation() }, [btn, panel]);
  return { wrap, off: () => document.removeEventListener('click', outside) };
}

// Fallback list navigation, shown only if the wheel module cannot load.
function fallbackNav(items) {
  const panel = el('nav', { class: 'fallnav glass', hidden: true, 'aria-label': 'Main' },
    items.map((n) => el('a', { href: '#' + n.to, class: 'fallnav__item', onclick: () => { panel.hidden = true; } }, iconLabel(n.ic, n.label, 16))));
  const btn = el('button', { class: 'iconbtn', 'aria-label': 'Open navigation', icon: 'menu', onclick: (e) => { e.stopPropagation(); panel.hidden = !panel.hidden; } });
  return el('div', { class: 'fallnav-wrap' }, [btn, panel]);
}

async function createWheel(s) {
  const items = navItemsFor(s.who, getSettings().disabled).map(({ to, label, ic, badgeKey }) => ({ to, label, ic, badge: badgeKey ? getCounts()[badgeKey] || 0 : 0 }));
  try {
    const { createNavWheel } = await import('./navWheel.js');
    if (shell !== s) return;
    s.wheel?.destroy();
    s.wheel = createNavWheel({ items, current: s.current, onNavigate: (to) => navigate(to) });
    document.body.appendChild(s.wheel.el);
    s.fallbackSlot.replaceChildren();
    applyBadges(s, getCounts());
  } catch (e) {
    console.warn('[shell] nav wheel unavailable, using list navigation:', e.message);
    s.fallbackSlot.replaceChildren(fallbackNav(items));
  }
}

function applyBadges(s, counts) {
  s.bellUpdate(counts.notifications || 0);
  if (!s.wheel) return;
  navItemsFor(s.who, getSettings().disabled).filter((n) => n.badgeKey).forEach((n) => s.wheel.setBadge(n.to, counts[n.badgeKey] || 0));
}

function buildShell(profile) {
  const theme = themeButton();
  const { bell, update } = bellButton();
  const menu = accountMenu(profile);
  const fallbackSlot = el('div', { class: 'topbar__fallback' });
  const brandBits = brand(profile);
  const topbar = el('header', { class: 'topbar' }, [
    el('div', { class: 'topbar__left' }, [fallbackSlot, brandBits.node]),
    el('div', { class: 'topbar__right' }, [theme.btn, bell, menu.wrap]),
  ]);
  const content = el('div', { class: 'content__wrap' });
  const main = el('main', { class: 'content', id: 'main', tabindex: '-1' }, content);
  const root = el('div', { class: 'shell' }, [el('a', { href: '#main', class: 'skip-link', text: 'Skip to content', onclick: (e) => { e.preventDefault(); main.focus(); } }), topbar, main]);
  const s = { key: shellKey(profile), who: { role: profile.role, platformRole: profile.platformRole || null }, root, content, main, fallbackSlot, wheel: null, current: '/', bellUpdate: update, refreshOrg: brandBits.refresh, offs: [theme.off, menu.off] };
  let disabledKey = getSettings().disabled.join(',');
  s.offs.push(onCounts((c) => applyBadges(s, c)));
  s.offs.push(onSettings((st) => {
    const key = st.disabled.join(',');
    if (key !== disabledKey) { disabledKey = key; createWheel(s); }
  }));
  return s;
}

// Rebuilt when the user changes, or when their role does (a member who joins a school as a parent).
const shellKey = (profile) => `${profile._id}|${profile.role}|${profile.platformRole || ''}`;

/** Mounts a view's node inside the persistent shell. */
export function mountInShell(node, { profile, path }) {
  const app = document.getElementById('app');
  if (!shell || shell.key !== shellKey(profile)) {
    destroyShell();
    shell = buildShell(profile);
    createWheel(shell);
  }
  if (!shell.root.isConnected) app.replaceChildren(shell.root);
  shell.content.replaceChildren(node);
  shell.refreshOrg();
  shell.current = navRootFor(path)?.to || path;
  shell.wheel?.setCurrent(shell.current);
  shell.main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

/** Highlights the nav entry for a path without remounting (used for in-place view updates). */
export function setShellCurrent(path) {
  if (!shell) return;
  shell.current = navRootFor(path)?.to || path;
  shell.wheel?.setCurrent(shell.current);
}

export function destroyShell() {
  if (!shell) return;
  shell.offs.forEach((off) => off());
  shell.wheel?.destroy();
  shell.root.remove();
  shell = null;
}
