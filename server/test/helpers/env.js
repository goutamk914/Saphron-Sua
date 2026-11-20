// MUST be imported before anything that loads src/config/env.js.
// Pins every environment variable the server reads so tests never touch the
// real server/.env (which points at production) and never send real email/push.
import crypto from 'node:crypto';

Object.assign(process.env, {
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://127.0.0.1:1/never-used-in-tests',
  DEMO_MODE: 'true',
  ALLOW_SELF_SIGNUP: 'false',
  CLIENT_ORIGIN: '*',
  APP_URL: 'http://localhost:5050',
  SMTP_HOST: '',
  SMTP_PORT: '587',
  SMTP_USER: '',
  SMTP_PASS: '',
  MAIL_FROM: 'Saphron Sua Test <test@saphron.test>',
  VAPID_PUBLIC_KEY: '',
  VAPID_PRIVATE_KEY: '',
  VAPID_SUBJECT: '',
  FIREBASE_PROJECT_ID: '',
  FIREBASE_CLIENT_EMAIL: '',
  FIREBASE_PRIVATE_KEY: '',
  FIELD_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
});
