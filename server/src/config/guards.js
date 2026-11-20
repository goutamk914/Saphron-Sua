// Boot-time configuration guards (pure; no env or I/O imports so tests can call them directly).
const FIELD_KEY_RE = /^[0-9a-f]{64}$/i;
const PLACEHOLDER_KEY_RE = /^0{64}$/;
export const SELF_SIGNUP_ROLE = 'parent';

/** A FIELD_ENCRYPTION_KEY must be 64 hex characters (32 bytes). */
export const isValidFieldKey = (hex) => typeof hex === 'string' && FIELD_KEY_RE.test(hex);

const isPlaceholderKey = (hex) => PLACEHOLDER_KEY_RE.test(String(hex || ''));

function keyProblem(hex) {
  if (!isValidFieldKey(hex)) return 'FIELD_ENCRYPTION_KEY is missing or invalid (expected 64 hex characters).';
  if (isPlaceholderKey(hex)) return 'FIELD_ENCRYPTION_KEY is the all-zero placeholder from .env.example.';
  return null;
}

/**
 * @param {{ nodeEnv: string, demoMode: boolean, fieldEncryptionKey: string, selfSignupRole?: string }} cfg
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function bootConfigProblems(cfg) {
  const isProd = cfg.nodeEnv === 'production';
  const errors = [];
  const warnings = [];
  if (isProd && cfg.demoMode) {
    errors.push('DEMO_MODE=true is not allowed when NODE_ENV=production (demo tokens let anyone sign in as any email).');
  }
  const key = keyProblem(cfg.fieldEncryptionKey);
  if (key && isProd) errors.push(`${key} Messages and safety data would be stored unencrypted.`);
  else if (key) warnings.push(`${key} Sensitive fields will be stored in plain text (development only).`);
  if (cfg.selfSignupRole && cfg.selfSignupRole !== SELF_SIGNUP_ROLE) {
    warnings.push(`SELF_SIGNUP_ROLE="${cfg.selfSignupRole}" is ignored; self-signup always creates a pending "${SELF_SIGNUP_ROLE}" account.`);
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
