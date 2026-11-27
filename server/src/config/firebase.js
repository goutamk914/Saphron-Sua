import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { env } from './env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const FIREBASE_KEY_FILE = path.join(__dirname, '..', '..', 'serviceAccountKey.json');

/** Service-account JSON path: FIREBASE_SA_PATH (e.g. a Render secret file), else server/serviceAccountKey.json. */
export const firebaseKeyFile = () => env.firebase.saPath || FIREBASE_KEY_FILE;
export const firebaseKeyFileExists = () => fs.existsSync(firebaseKeyFile());
export const hasFirebaseEnvCredentials = () => Boolean(env.firebase.projectId && env.firebase.clientEmail && env.firebase.privateKey);

function credentialFromSources() {
  if (firebaseKeyFileExists()) {
    return { credential: cert(JSON.parse(fs.readFileSync(firebaseKeyFile(), 'utf-8'))), source: 'service account file' };
  }
  if (hasFirebaseEnvCredentials()) {
    const { projectId, clientEmail, privateKey } = env.firebase;
    return { credential: cert({ projectId, clientEmail, privateKey }), source: 'environment variables' };
  }
  return null;
}

/**
 * Initialize the Firebase Admin SDK from FIREBASE_SA_PATH / server/serviceAccountKey.json,
 * or from the FIREBASE_* env vars. Optional in demo mode. Never logs key material.
 */
export function initFirebase() {
  if (getApps().length) return true;
  try {
    const found = credentialFromSources();
    if (found) {
      initializeApp({ credential: found.credential });
      console.log(`[firebase] initialized from ${found.source}`);
      return true;
    }
  } catch (err) {
    console.warn('[firebase] initialization failed:', err.name);
  }
  if (env.demoMode) console.log('[firebase] not configured; running in DEMO_MODE (demo tokens accepted).');
  else console.warn('[firebase] not configured and DEMO_MODE is false - token verification will fail.');
  return false;
}

export const isFirebaseReady = () => getApps().length > 0;

/** Firebase Auth client (only call when isFirebaseReady()). */
export const firebaseAuth = () => getAuth();

/**
 * Best-effort: revoke refresh tokens and disable (or delete) a Firebase user.
 * Never throws; returns what happened for logging/tests.
 */
export async function lockFirebaseUser(uid, { remove = false } = {}) {
  if (!uid || !isFirebaseReady() || String(uid).startsWith('demo_')) return 'skipped';
  try {
    const auth = getAuth();
    await auth.revokeRefreshTokens(uid);
    if (remove) await auth.deleteUser(uid);
    else await auth.updateUser(uid, { disabled: true });
    return remove ? 'deleted' : 'disabled';
  } catch (err) {
    console.warn(`[firebase] could not ${remove ? 'delete' : 'disable'} user: ${err.code || err.name}`);
    return 'failed';
  }
}

/** Best-effort: re-enable a Firebase user disabled by lockFirebaseUser (platform reactivation). Never throws. */
export async function unlockFirebaseUser(uid) {
  if (!uid || !isFirebaseReady() || String(uid).startsWith('demo_')) return 'skipped';
  try {
    await getAuth().updateUser(uid, { disabled: false });
    return 'enabled';
  } catch (err) {
    console.warn(`[firebase] could not enable user: ${err.code || err.name}`);
    return 'failed';
  }
}
