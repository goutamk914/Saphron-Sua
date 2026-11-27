import {
  auth, firebaseConfigured, makeProvider, onAuthStateChanged, signInWithPopup, signInWithRedirect, getRedirectResult, signOut,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendEmailVerification, reload,
} from './firebase.js';
import { api, setTokenGetter, setAgeCheckHandler } from './api.js';
import { CONFIG } from './config.js';
import { on as onRealtime, connect as connectRealtime, disconnect as disconnectRealtime } from './realtime.js';

const VERIFY_EMAIL_PREFIX = 'Please verify your email';
const DEMO_KEY = 'sua_demo_email';

const storage = {
  get: (k) => { try { return window.localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { window.localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
  remove: (k) => { try { window.localStorage.removeItem(k); } catch { /* storage unavailable */ } },
};

const state = {
  loading: true,
  fbUser: null,
  // Demo sign-in exists only while the server reports demoMode (GET /api/auth/config).
  demoMode: false,
  demoEmail: null,
  profile: null,
  error: null,
  // Signed in, but the school admin has not approved this self-signup yet.
  pending: null,
  // Signed in to a general account that has not confirmed its date of birth yet: { email, displayName }.
  // Nothing else (session, socket, settings) starts until it is confirmed.
  ageCheck: null,
  // The server refused this email at sign-in (age lockout); the login view offers sign-out.
  ageLocked: false,
  // The server refused an unverified email; the login view offers "I've verified" / "Resend".
  needsVerification: false,
  // One-off info line for the login view (e.g. "verification email sent").
  notice: null,
};
const subs = new Set();
const emit = () => subs.forEach((fn) => fn(state));
export const getState = () => state;
export const subscribe = (fn) => { subs.add(fn); return () => subs.delete(fn); };

setTokenGetter(async () => {
  if (state.demoMode && state.demoEmail) return 'demo:' + state.demoEmail;
  if (state.fbUser) return state.fbUser.getIdToken();
  return null;
});

async function loadProfile() {
  if (!state.demoEmail && !state.fbUser) { state.profile = null; state.loading = false; emit(); return; }
  try {
    state.error = null;
    state.needsVerification = false;
    state.ageLocked = false;
    const data = await api.get('/auth/me');
    const user = data?.user;
    const who = user ? { email: user.email, displayName: user.displayName } : null;
    state.pending = user?.pendingApproval ? who : null;
    state.ageCheck = !state.pending && (data?.needsAgeCheck === true || user?.needsAgeCheck === true) ? who : null;
    state.profile = state.pending || state.ageCheck ? null : user;
  } catch (e) {
    state.error = e.message;
    state.needsVerification = String(e.message || '').startsWith(VERIFY_EMAIL_PREFIX);
    state.ageLocked = e.data?.ageLocked === true;
    state.profile = null;
    state.pending = null;
    state.ageCheck = null;
  } finally {
    state.loading = false;
    emit();
  }
}

// Any request refused with 403 needsAgeCheck: re-read the profile so the age gate replaces the page.
let ageRecheck = null;
setAgeCheckHandler(() => {
  if (state.ageCheck || ageRecheck) return;
  ageRecheck = loadProfile().finally(() => { ageRecheck = null; });
});

const BIRTH_DATE_RX = /^\d{4}-\d{2}-\d{2}$/;
/**
 * Sends the date of birth (never stored by the server). 13+: the profile loads and the app starts.
 * Younger: the server removes the account; the result carries { removed: true, message }.
 * @returns {Promise<{ confirmed: boolean, removed?: boolean, message?: string }>}
 */
export async function confirmAge(birthDate) {
  if (!BIRTH_DATE_RX.test(String(birthDate || ''))) throw new Error('Enter your full date of birth.');
  const result = await api.post('/auth/me/age', { birthDate });
  if (!result?.confirmed) return { confirmed: false, removed: result?.removed === true, message: result?.message || '' };
  state.ageCheck = null;
  state.profile = result.user;
  emit();
  return { confirmed: true };
}

/** Server-side public config; demo mode is off unless the server says otherwise. */
async function loadDemoMode() {
  try {
    const cfg = await api.get('/auth/config');
    return cfg?.demoMode === true;
  } catch (e) {
    console.warn('[auth] public config unavailable:', e.message);
    return false;
  }
}

export async function initAuth() {
  state.demoMode = await loadDemoMode();
  const stored = state.demoMode ? storage.get(DEMO_KEY) : null;
  state.demoEmail = stored || null;
  if (!state.demoMode) storage.remove(DEMO_KEY);
  if (firebaseConfigured) {
    // Complete any redirect-based sign-in that bounced back to the app.
    getRedirectResult(auth).catch(() => {});
    onAuthStateChanged(auth, (u) => { state.fbUser = u; loadProfile(); });
  } else {
    loadProfile();
  }
}

function enforceDomain(user) {
  const dom = CONFIG.ALLOWED_EMAIL_DOMAIN;
  if (dom && !(user.email || '').endsWith('@' + dom)) {
    signOut(auth);
    throw new Error('Please sign in with your @' + dom + ' account.');
  }
}
function friendly(err) {
  const c = err?.code || '';
  if (c === 'auth/operation-not-allowed') return "That sign-in method isn't enabled yet in Firebase.";
  if (c === 'auth/popup-closed-by-user') return 'Sign-in was cancelled.';
  if (c === 'auth/invalid-credential' || c === 'auth/wrong-password') return 'Incorrect email or password.';
  if (c === 'auth/email-already-in-use') return 'That email already has an account — sign in instead.';
  if (c === 'auth/weak-password') return 'Password must be at least 6 characters.';
  if (c === 'auth/too-many-requests') return 'Too many attempts. Please wait a few minutes and try again.';
  return err?.message || 'Sign-in failed.';
}

export async function loginWithProvider(key) {
  if (!firebaseConfigured) throw new Error('Sign-in is not configured.');
  const provider = makeProvider(key);
  try {
    const r = await signInWithPopup(auth, provider);
    enforceDomain(r.user);
  } catch (e) {
    const code = e?.code || '';
    // If the popup was blocked or couldn't communicate, fall back to a full-page redirect.
    if (code === 'auth/popup-blocked' || code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      await signInWithRedirect(auth, provider);
      return;
    }
    throw new Error(friendly(e));
  }
}
export async function loginWithEmail(email, password) {
  try { const r = await signInWithEmailAndPassword(auth, email, password); enforceDomain(r.user); }
  catch (e) { throw new Error(friendly(e)); }
}
export async function signUpWithEmail(email, password) {
  let r;
  try { r = await createUserWithEmailAndPassword(auth, email, password); enforceDomain(r.user); }
  catch (e) { throw new Error(friendly(e)); }
  try {
    await sendEmailVerification(r.user);
    state.notice = `We sent a verification link to ${r.user.email}. Open it, then come back and choose "I've verified my email".`;
  } catch {
    state.notice = "Your account was created, but we couldn't send the verification email. Use \"Resend verification email\" to try again.";
  }
  emit();
}
/** After the user clicks the emailed link: refresh the Firebase user + token, then retry the profile. */
export async function recheckVerification() {
  if (!auth?.currentUser) throw new Error('Please sign in again.');
  await reload(auth.currentUser);
  if (!auth.currentUser.emailVerified) throw new Error("We couldn't confirm your email yet. Open the link in the email we sent, then try again.");
  await auth.currentUser.getIdToken(true);
  state.notice = null;
  await loadProfile();
}
export async function resendVerification() {
  if (!auth?.currentUser) throw new Error('Please sign in again.');
  try { await sendEmailVerification(auth.currentUser); }
  catch (e) { throw new Error(friendly(e)); }
  state.notice = `Verification email sent to ${auth.currentUser.email}.`;
  emit();
}
const DEMO_EMAIL_RX = /^[^\s@]{1,64}@[^\s@]{1,190}$/;
export function loginDemo(email) {
  if (!state.demoMode) throw new Error('Demo sign-in is not available on this server.');
  const clean = String(email || '').trim().toLowerCase();
  if (!DEMO_EMAIL_RX.test(clean)) throw new Error('Enter an email address.');
  storage.set(DEMO_KEY, clean);
  state.demoEmail = clean; state.loading = true; state.notice = null; emit(); loadProfile();
}
/**
 * Clears the auth state and signs out of Firebase. Use signOutEverywhere() (signout.js) from UI.
 * `notice` is an optional line for the sign-in page (e.g. why the account was removed).
 */
export async function logout({ notice = null } = {}) {
  storage.remove(DEMO_KEY);
  state.demoEmail = null; state.profile = null; state.pending = null; state.needsVerification = false; state.notice = notice; state.error = null;
  state.ageCheck = null; state.ageLocked = false;
  if (firebaseConfigured) { try { await signOut(auth); } catch (e) { void e; } }
  emit();
}
export const refresh = loadProfile;

// The server ends a socket whose token expired; reconnect so the auth callback sends a fresh token.
onRealtime('auth:expired', () => {
  if (!state.profile) return;
  disconnectRealtime();
  connectRealtime();
});
export { firebaseConfigured };
