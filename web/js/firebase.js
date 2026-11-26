// Firebase Auth SDK, pinned to 10.12.5 on gstatic.
// Why not SRI: these are static ES-module imports, and `import ... from 'https://...'` cannot carry
// an `integrity` hash (import-map integrity is too new and would need a hash for every transitive
// chunk). The CSP narrows the risk instead: script-src allows only the exact versioned path
// https://www.gstatic.com/firebasejs/10.12.5/ (plus apis.google.com, which the SDK itself loads for
// popup/redirect sign-in). If you bump the version, update BOTH these URLs and the server CSP.
// Self-hosting option (removes gstatic from script-src): `npm i firebase@10.12.5`, bundle only
// firebase/app + firebase/auth with esbuild into /app/vendor/firebase-auth.<hash>.js, import that
// file here, and drop the gstatic entry from the CSP and the preconnect in index.html.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInWithPopup, signInWithRedirect, getRedirectResult, signOut,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendEmailVerification, reload,
  GoogleAuthProvider, OAuthProvider,
} from 'https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js';
import { CONFIG } from './config.js';

export const firebaseConfigured = Boolean(CONFIG.FIREBASE.apiKey && CONFIG.FIREBASE.projectId);
const app = firebaseConfigured ? initializeApp(CONFIG.FIREBASE) : null;
export const auth = app ? getAuth(app) : null;

export function makeProvider(key) {
  switch (key) {
    case 'google': { const p = new GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' }); return p; }
    case 'microsoft': { const p = new OAuthProvider('microsoft.com'); p.setCustomParameters({ prompt: 'select_account' }); return p; }
    default: throw new Error('Unknown provider ' + key);
  }
}

export {
  onAuthStateChanged, signInWithPopup, signInWithRedirect, getRedirectResult, signOut,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendEmailVerification, reload,
};
