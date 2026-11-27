// Per-login session: settings, appearance, org onboarding status, realtime, notifier.
import { api } from './api.js';
import { loadSettings, onSettings, resetSettings } from './settingsStore.js';
import { setThemePref, setReduceMotion } from './theme.js';
import { connect, disconnect, on } from './realtime.js';
import { startNotifier, stopNotifier } from './notifier.js';
import { registerServiceWorker } from './push.js';

let session = null; // { key, ready: Promise, setup: boolean }

// A new session when the user changes or their role does (a member who joins a school as a parent).
const sessionKey = (profile) => `${profile?._id}|${profile?.role}`;

onSettings(({ values, loaded }) => {
  if (!loaded) return;
  if (values['appearance.theme']) setThemePref(values['appearance.theme']);
  setReduceMotion(values['appearance.reduceMotion']);
});

// Only an organization admin can be sent to the setup wizard (never a member or the platform owner).
async function loadOrgStatus(profile) {
  if (profile.role !== 'admin') return false;
  try {
    const d = await api.get('/admin/school');
    const done = d.onboardingComplete ?? d.org?.onboardingComplete;
    return !d.org || done === false;
  } catch (e) {
    console.warn('[session] org status unavailable:', e.message);
    return false;
  }
}

/** Starts (once per user) and resolves when the app can render routes. */
export function ensureSession(profile) {
  if (session && session.key === sessionKey(profile)) return session.ready;
  endSession();
  const s = { key: sessionKey(profile), setup: false, ready: null };
  s.ready = (async () => {
    const [, needsSetup] = await Promise.all([loadSettings(), loadOrgStatus(profile)]);
    s.setup = needsSetup;
    connect();
    // A parent or admin changing this user's locks/disabled pages applies live, no reload.
    s.offSettings = on('settings:updated', () => { loadSettings(); });
    startNotifier(profile);
    registerServiceWorker();
    s.done = true;
  })();
  session = s;
  return s.ready;
}
export const sessionReady = (profile) => Boolean(session && session.key === sessionKey(profile) && session.done);
export const needsSetup = () => Boolean(session?.setup);
export function markSetupComplete() { if (session) session.setup = false; }

export function endSession() {
  if (!session) return;
  session.offSettings?.();
  session = null;
  disconnect();
  stopNotifier();
  resetSettings();
}
