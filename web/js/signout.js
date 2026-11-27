// Full sign-out for shared school devices: nothing from this account should survive it.
import { logout } from './auth.js';
import { endSession } from './session.js';
import { unsubscribePush, closeAllNotifications } from './push.js';

const APP_KEY_PREFIX = 'sua_';
// The light/dark choice is a device display preference with no personal data; keeping it
// avoids a theme flip on the sign-in page. Every other sua_* key is removed.
const KEPT_KEYS = new Set(['sua_theme']);

function clearStore(getStorage) {
  try {
    const storage = getStorage();
    const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
    keys.filter((k) => k && k.startsWith(APP_KEY_PREFIX) && !KEPT_KEYS.has(k)).forEach((k) => storage.removeItem(k));
  } catch (e) {
    console.warn('[signout] storage unavailable:', e.message);
  }
}

/**
 * Order matters: the push unsubscribe needs the still-valid token, so it runs before the
 * session and the Firebase user are cleared. Firebase signOut also clears its IndexedDB copy.
 * `opts.notice` is shown on the sign-in page afterwards (e.g. why the account was removed).
 */
export async function signOutEverywhere(opts = {}) {
  await unsubscribePush();
  await closeAllNotifications();
  endSession(); // socket disconnect, notifier counts/banners, cached settings
  clearStore(() => window.localStorage);
  clearStore(() => window.sessionStorage);
  await logout({ notice: opts.notice || null });
}
