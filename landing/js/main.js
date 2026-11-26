/* Saphron Sua - launch site behavior (dependency-free) */

/* "Sign in" -> your live app. Change to your Render URL, or
   http://localhost:5050 while testing locally. */
const APP_URL = '/app';
const THEME_KEY = 'sua_theme';
const THEME_COLORS = { light: '#fffdf8', dark: '#050505' };
const COMPACT_MARGIN = 120;               // px before the hero ends that the island contracts
const ACTIVE_BAND = '-40% 0px -55% 0px';  // the slice of viewport that decides the active section

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const darkScheme = matchMedia('(prefers-color-scheme: dark)');
const mobileNav = matchMedia('(max-width: 819.98px)');
const root = document.documentElement;

document.querySelectorAll('.js-signin').forEach((a) => { a.href = APP_URL; });

/* ------------------------------------------------------------
   Theme: OS preference by default, toggle saves an explicit choice.
   js/theme-boot.js (blocking, in <head>) already set data-theme before paint.
   ------------------------------------------------------------ */
function readStoredTheme() {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === 'dark' || value === 'light' ? value : null;
  } catch (err) {
    return null; // storage blocked (private mode, sandbox): fall back to OS preference
  }
}

function storeTheme(theme) {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch (err) {
    /* storage blocked: the choice still applies for this visit */
  }
}

function applyTheme(theme) {
  root.setAttribute('data-theme', theme);
  const toggle = document.getElementById('theme-toggle');
  if (toggle) {
    toggle.setAttribute('aria-pressed', String(theme === 'dark'));
    toggle.title = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLORS[theme]);
}

function initTheme() {
  const osTheme = () => (darkScheme.matches ? 'dark' : 'light');
  applyTheme(readStoredTheme() || osTheme());

  const toggle = document.getElementById('theme-toggle');
  if (toggle) {
    toggle.addEventListener('click', () => {
      const next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      storeTheme(next);
    });
  }
  /* Follow live OS changes until the visitor makes an explicit choice. */
  darkScheme.addEventListener('change', () => {
    if (!readStoredTheme()) applyTheme(osTheme());
  });
}

/* ------------------------------------------------------------
   Island: compacts past the hero.
   ------------------------------------------------------------ */
function initCompactNav(nav) {
  const hero = document.getElementById('hero');
  if (!hero) return;
  const io = new IntersectionObserver(([entry]) => {
    nav.classList.toggle('is-compact', !entry.isIntersecting);
  }, { rootMargin: `-${COMPACT_MARGIN}px 0px 0px 0px` });
  io.observe(hero);
}

/* Sliding glass lens that sits behind the active link. */
function createLens(container) {
  let target = null;
  const place = () => {
    if (!target) { container.classList.remove('has-lens'); return; }
    container.style.setProperty('--lens-x', `${target.offsetLeft}px`);
    container.style.setProperty('--lens-w', `${target.offsetWidth}px`);
    container.classList.add('has-lens');
  };
  /* Re-measure when the pill resizes (compact mode, font swap, viewport). */
  if ('ResizeObserver' in window) new ResizeObserver(place).observe(container);
  return { moveTo(link) { target = link; place(); } };
}

/* Highlight the link for the section crossing the upper-middle of the viewport. */
function initActiveSection(links, onChange) {
  const pairs = links
    .map((link) => ({ link, section: document.querySelector(link.hash) }))
    .filter((pair) => pair.section);
  if (!pairs.length) return;

  const visible = new Set();
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => (e.isIntersecting ? visible.add(e.target) : visible.delete(e.target)));
    const current = pairs.find((pair) => visible.has(pair.section));
    if (current) { onChange(current.link); return; }
    /* Above the first section (hero) nothing is active; below the last, keep the last. */
    if (pairs[0].section.getBoundingClientRect().top > 0) onChange(null);
  }, { rootMargin: ACTIVE_BAND });
  pairs.forEach((pair) => io.observe(pair.section));
}

/* Mobile: the island's menu button morphs it into a glass sheet. */
function initMobileMenu(island) {
  const toggle = island.querySelector('.island__toggle');
  const panel = island.querySelector('.island__panel');
  if (!toggle || !panel) return;

  const isOpen = () => island.classList.contains('is-open');
  const setOpen = (open, restoreFocus = false) => {
    island.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    if (!open && restoreFocus) toggle.focus();
  };

  toggle.addEventListener('click', () => setOpen(!isOpen()));
  panel.addEventListener('click', (e) => { if (e.target.closest('a')) setOpen(false); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) setOpen(false, true);
  });
  document.addEventListener('pointerdown', (e) => {
    if (isOpen() && !island.contains(e.target)) setOpen(false);
  });
  /* Keyboard users tabbing out of the open sheet close it too. */
  island.addEventListener('focusout', (e) => {
    if (isOpen() && e.relatedTarget && !island.contains(e.relatedTarget)) setOpen(false);
  });
  mobileNav.addEventListener('change', (e) => { if (!e.matches) setOpen(false); });
}

function initIsland() {
  const nav = document.getElementById('nav');
  const island = document.getElementById('island');
  if (!nav || !island) return;
  const container = island.querySelector('.island__links');
  const links = [...container.querySelectorAll('a[href^="#"]')];
  const lens = createLens(container);

  const setActive = (link) => {
    links.forEach((a) => (a === link ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current')));
    lens.moveTo(link);
  };
  links.forEach((a) => a.addEventListener('click', () => setActive(a)));

  initCompactNav(nav);
  initActiveSection(links, setActive);
  initMobileMenu(island);
}

/* ------------------------------------------------------------
   Reveal-on-scroll.
   ------------------------------------------------------------ */
function initReveal() {
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
  }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
  document.querySelectorAll('.reveal').forEach((el, i) => {
    el.style.transitionDelay = `${Math.min(i % 4, 3) * 60}ms`;
    io.observe(el);
  });
}

/* Cursor tilt on every screenshot - follows the pointer in any direction. */
function initTilt() {
  if (reduceMotion.matches) return;
  document.querySelectorAll('.frame').forEach((f) => {
    f.addEventListener('pointermove', (e) => {
      const r = f.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width - 0.5;   // -0.5 .. 0.5
      const py = (e.clientY - r.top) / r.height - 0.5;
      const ry = (px * 18).toFixed(2);
      const rx = (-py * 15).toFixed(2);
      f.style.transform = `perspective(1200px) rotateY(${ry}deg) rotateX(${rx}deg) translateY(-4px)`;
    });
    f.addEventListener('pointerleave', () => { f.style.transform = 'perspective(1200px)'; });
  });
}

initTheme();
initIsland();
initReveal();
initTilt();
