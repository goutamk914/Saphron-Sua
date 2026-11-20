// Theme preference: 'system' (default, follows prefers-color-scheme) | 'light' | 'dark'.
const KEY = 'sua_theme';
const PREFS = ['system', 'light', 'dark'];
const mq = window.matchMedia('(prefers-color-scheme: dark)');
let pref = readPref();

function readPref() {
  try {
    const v = localStorage.getItem(KEY);
    return PREFS.includes(v) ? v : 'system';
  } catch { return 'system'; }
}
function apply() {
  const theme = pref === 'system' ? (mq.matches ? 'dark' : 'light') : pref;
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.dataset.themePref = pref;
  window.dispatchEvent(new CustomEvent('sua:theme', { detail: { theme, pref } }));
}

export function initTheme() {
  apply();
  mq.addEventListener('change', () => { if (pref === 'system') apply(); });
}
export function setThemePref(next) {
  if (!PREFS.includes(next) || next === pref) return;
  pref = next;
  try { localStorage.setItem(KEY, next); } catch { /* storage unavailable: keep in memory */ }
  apply();
}
export const themePref = () => pref;
export const currentTheme = () => document.documentElement.getAttribute('data-theme');
/** Flip between explicit light and dark (topbar button). Returns the new theme. */
export function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  setThemePref(next);
  return next;
}
export function setReduceMotion(on) {
  document.documentElement.toggleAttribute('data-reduce-motion', Boolean(on));
}
