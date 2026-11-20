import dotenv from 'dotenv';
dotenv.config();

const bool = (v, d = false) => (v === undefined ? d : String(v).toLowerCase() === 'true');
const DEFAULT_APP_URL = 'http://localhost:5050';
const DEFAULT_SMTP_PORT = 587;

export const env = {
  port: Number(process.env.PORT || 5000),
  nodeEnv: process.env.NODE_ENV || 'development',
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  mongoUri: process.env.MONGODB_URI || 'mongodb://localhost:27017/saphron_sua',
  // Demo tokens ("demo:<email>") are accepted only when explicitly enabled. Never in production
  // (src/config/guards.js refuses to boot with NODE_ENV=production and DEMO_MODE=true).
  demoMode: bool(process.env.DEMO_MODE, false),
  // When true, a verified login for an email that has no account yet creates a
  // PENDING parent account that a school admin must approve. Off = admins add users first.
  allowSelfSignup: bool(process.env.ALLOW_SELF_SIGNUP, false),
  selfSignupRole: (process.env.SELF_SIGNUP_ROLE || 'parent').toLowerCase(),
  fieldEncryptionKey: process.env.FIELD_ENCRYPTION_KEY || '',
  rateLimitMax: Number(process.env.RATE_LIMIT_MAX || 300),
  // Public base URL of the app, used for links in emails.
  appUrl: (process.env.APP_URL || DEFAULT_APP_URL).replace(/\/+$/, ''),
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT || DEFAULT_SMTP_PORT),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
  },
  mailFrom: process.env.MAIL_FROM || 'Saphron Sua <no-reply@saphron.org>',
  vapid: {
    publicKey: process.env.VAPID_PUBLIC_KEY || '',
    privateKey: process.env.VAPID_PRIVATE_KEY || '',
    subject: process.env.VAPID_SUBJECT || 'mailto:admin@saphron.org',
  },
  firebase: {
    projectId: process.env.FIREBASE_PROJECT_ID || '',
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL || '',
    privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
  },
};

export const isProd = env.nodeEnv === 'production';

/** CORS origin option shared by HTTP and Socket.IO. */
export function corsOrigin() {
  return env.clientOrigin === '*' ? true : env.clientOrigin.split(',').map((s) => s.trim());
}
