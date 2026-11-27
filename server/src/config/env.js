import dotenv from 'dotenv';

// SAPHRON_SKIP_DOTENV=1 (sandbox + tests) never reads server/.env, so a local run can
// never pick up the production MONGODB_URI or keys by accident.
if (process.env.SAPHRON_SKIP_DOTENV !== '1') dotenv.config();

const bool = (v, d = false) => (v === undefined || v === '' ? d : String(v).toLowerCase() === 'true');
const num = (v, d) => (v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
const DEFAULT_APP_URL = 'http://localhost:5050';
const DEFAULT_SMTP_PORT = 587;
const DEFAULT_CLIENT_ORIGIN = 'http://localhost:5173';
const DEFAULT_MONGO_URI = 'mongodb://localhost:27017/saphron_sua';
export const SAFETY_EMAIL_DETAILS = Object.freeze(['full', 'summary']);

export const env = {
  port: Number(process.env.PORT || 5000),
  nodeEnv: process.env.NODE_ENV || 'development',
  clientOrigin: process.env.CLIENT_ORIGIN || DEFAULT_CLIENT_ORIGIN,
  clientOriginSet: Boolean(process.env.CLIENT_ORIGIN),
  mongoUri: process.env.MONGODB_URI || DEFAULT_MONGO_URI,
  mongoUriSet: Boolean(process.env.MONGODB_URI),
  // Demo tokens ("demo:<email>") are accepted only when explicitly enabled. Never in production.
  demoMode: bool(process.env.DEMO_MODE, false),
  // Verified sign-in with no account -> a new general ("member") account, tied to no organization.
  // false: nobody can create a general account (only the first-user bootstrap admin is created).
  allowSelfSignup: bool(process.env.ALLOW_SELF_SIGNUP, false),
  selfSignupRole: (process.env.SELF_SIGNUP_ROLE || 'member').toLowerCase(),
  // Only these (verified) emails may become the first admin of an empty database.
  bootstrapAdminEmails: list(process.env.BOOTSTRAP_ADMIN_EMAILS || process.env.BOOTSTRAP_ADMIN_EMAIL).map((e) => e.toLowerCase()),
  // Verified emails that get platformRole "owner" at sign-in (general accounts only; never hard-coded).
  platformOwnerEmails: list(process.env.PLATFORM_OWNER_EMAILS).map((e) => e.toLowerCase()),
  // Staff (teacher/admin) must sign in with Google/Microsoft SSO (district MFA) when true.
  staffSsoRequired: bool(process.env.STAFF_SSO_REQUIRED, false),
  fieldEncryptionKey: process.env.FIELD_ENCRYPTION_KEY || '',
  // "id1:hex,id2:hex" - first entry is the active (write) key.
  fieldEncryptionKeys: process.env.FIELD_ENCRYPTION_KEYS || '',
  // HMAC salt for IP hashes in audit/acknowledgement records.
  auditSalt: process.env.AUDIT_SALT || process.env.IP_HASH_PEPPER || '',
  // Express "trust proxy": Render terminates TLS on exactly one proxy hop.
  trustProxy: num(process.env.TRUST_PROXY, 1),
  firebaseAuthDomain: process.env.FIREBASE_AUTH_DOMAIN || 'saphron-sua.firebaseapp.com',
  // Global per-IP ceiling (requests/minute on /api). Schools share NAT addresses.
  rateLimitMax: num(process.env.RATE_LIMIT_MAX, 600),
  userRateLimitMax: num(process.env.USER_RATE_LIMIT_MAX, 300),
  // Public base URL of the app, used for links in emails.
  appUrl: (process.env.APP_URL || DEFAULT_APP_URL).replace(/\/+$/, ''),
  appUrlSet: Boolean(process.env.APP_URL),
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT || DEFAULT_SMTP_PORT),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
  },
  resendApiKey: process.env.RESEND_API_KEY || '',
  mailFrom: process.env.MAIL_FROM || 'Saphron Sua <no-reply@saphron.org>',
  safetyEmailDetail: SAFETY_EMAIL_DETAILS.includes(process.env.SAFETY_EMAIL_DETAIL) ? process.env.SAFETY_EMAIL_DETAIL : 'full',
  guardianLinkHoldHours: num(process.env.GUARDIAN_LINK_HOLD_HOURS, 24),
  vapid: {
    publicKey: process.env.VAPID_PUBLIC_KEY || '',
    privateKey: process.env.VAPID_PRIVATE_KEY || '',
    subject: process.env.VAPID_SUBJECT || 'mailto:admin@saphron.org',
  },
  firebase: {
    projectId: process.env.FIREBASE_PROJECT_ID || '',
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL || '',
    privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    saPath: process.env.FIREBASE_SA_PATH || '',
  },
};

export const isProd = env.nodeEnv === 'production';

/** Allowed CORS origins (never "reflect anything with credentials"). '*' is honoured outside production only. */
export function corsOrigin() {
  if (env.clientOrigin === '*') return !isProd;
  return list(env.clientOrigin);
}
