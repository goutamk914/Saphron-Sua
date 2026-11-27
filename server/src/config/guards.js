// Boot-time configuration guards (pure; no env or I/O imports so tests can call them directly).
import { keyringProblem, isValidFieldKey } from './keyring.js';

// A new self-signup is always a general account (see services/accounts/provision.js).
export const SELF_SIGNUP_ROLE = 'member';
export { isValidFieldKey };

const LOCAL_ORIGIN_RE = /localhost|127\.0\.0\.1|\[::1\]/i;

/** Production-only CORS problem: wildcard, localhost or plain http origins. */
export function clientOriginProblem(origin) {
  const value = String(origin || '').trim();
  if (!value) return 'CLIENT_ORIGIN is not set (expected the exact https origin(s) of the app).';
  if (value.split(',').some((o) => o.trim() === '*')) return 'CLIENT_ORIGIN="*" is not allowed in production.';
  if (LOCAL_ORIGIN_RE.test(value)) return 'CLIENT_ORIGIN must not contain localhost in production.';
  if (value.split(',').some((o) => !o.trim().startsWith('https://'))) return 'CLIENT_ORIGIN entries must be https:// origins in production.';
  return null;
}

function productionErrors(cfg) {
  const errors = [];
  if (cfg.demoMode) errors.push('DEMO_MODE=true is not allowed when NODE_ENV=production (demo tokens let anyone sign in as any email).');
  if (cfg.mongoUriSet === false) errors.push('MONGODB_URI is not set.');
  if (cfg.firebaseConfigured === false) errors.push('Firebase Admin credentials are missing (FIREBASE_PROJECT_ID/CLIENT_EMAIL/PRIVATE_KEY or FIREBASE_SA_PATH).');
  if (cfg.clientOrigin !== undefined) {
    const origin = clientOriginProblem(cfg.clientOriginSet === false ? '' : cfg.clientOrigin);
    if (origin) errors.push(origin);
  }
  if (cfg.appUrl !== undefined && !String(cfg.appUrl).startsWith('https://')) errors.push('APP_URL must be an https:// URL in production.');
  return errors;
}

function productionWarnings(cfg) {
  const warnings = [];
  if (cfg.mailConfigured === false) warnings.push('No email transport (RESEND_API_KEY or SMTP_HOST): safety emails are disabled.');
  if (cfg.bootstrapAdminEmails && !cfg.bootstrapAdminEmails.length) {
    warnings.push('BOOTSTRAP_ADMIN_EMAILS is unset: an EMPTY database cannot be claimed by anyone (checked at first sign-in).');
  }
  return warnings;
}

/**
 * @param {{ nodeEnv: string, demoMode: boolean, fieldEncryptionKey?: string, fieldEncryptionKeys?: string,
 *   selfSignupRole?: string, mongoUriSet?: boolean, firebaseConfigured?: boolean, clientOrigin?: string,
 *   clientOriginSet?: boolean, appUrl?: string, mailConfigured?: boolean, bootstrapAdminEmails?: string[] }} cfg
 *   Optional fields are only checked when present (so callers can test one rule at a time).
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function bootConfigProblems(cfg) {
  const isProd = cfg.nodeEnv === 'production';
  const errors = isProd ? productionErrors(cfg) : [];
  const warnings = isProd ? productionWarnings(cfg) : [];
  const key = keyringProblem(cfg);
  if (key && isProd) errors.push(`${key} Messages and safety data would be stored unencrypted.`);
  else if (key) warnings.push(`${key} Sensitive fields will be stored in plain text (development only).`);
  if (cfg.selfSignupRole && cfg.selfSignupRole !== SELF_SIGNUP_ROLE) {
    warnings.push(`SELF_SIGNUP_ROLE="${cfg.selfSignupRole}" is ignored; self-signup always creates a general "${SELF_SIGNUP_ROLE}" account.`);
  }
  return { errors, warnings };
}

/** Log problems; exit(1) on any error. `exit`/`log` are injectable for tests. */
export function enforceBootConfig(cfg, { exit = (code) => process.exit(code), log = console } = {}) {
  const { errors, warnings } = bootConfigProblems(cfg);
  warnings.forEach((w) => log.warn(`[config] WARNING: ${w}`));
  if (!errors.length) return true;
  errors.forEach((e) => log.error(`[config] FATAL: ${e}`));
  log.error('[config] Refusing to start. Fix the configuration above and redeploy.');
  exit(1);
  return false;
}
