#!/usr/bin/env node
// Local sandbox: an in-memory MongoDB + demo accounts. Never reads server/.env, never
// touches a real database, Firebase project, mail server or push service.
//   npm run dev:sandbox     (from the repo root or from server/)
import crypto from 'node:crypto';

const PORT = 5050;
const DOMAIN = 'sandbox.test';
// Signs in as a brand-new self-signup (a general account) so the parent-code flow can be tried end to end.
const SIGNUP_DEMO = `newparent@${DOMAIN}`;
// General (member) accounts, created at first demo sign-in (they start at the age gate).
// The owner is a general account listed in PLATFORM_OWNER_EMAILS, so it gets the Platform console.
const OWNER_DEMO = `owner@${DOMAIN}`;
const MEMBER_DEMOS = Object.freeze([`member1@${DOMAIN}`, `member2@${DOMAIN}`, OWNER_DEMO]);
export const SANDBOX_ACCOUNTS = Object.freeze([
  { email: `admin@${DOMAIN}`, name: 'Sam Admin', role: 'admin' },
  { email: `teacher@${DOMAIN}`, name: 'Ms. Rivera', role: 'teacher', classroom: 'Room 1' },
  { email: `student@${DOMAIN}`, name: 'Ava Student', role: 'student', grade: '3', classroom: 'Room 1', guardianEmails: [`parent@${DOMAIN}`] },
  { email: `student2@${DOMAIN}`, name: 'Ben Student', role: 'student', grade: '3', classroom: 'Room 1' },
  { email: `parent@${DOMAIN}`, name: 'Pat Parent', role: 'parent' },
]);

if (process.env.NODE_ENV === 'production') {
  console.error('[sandbox] Refusing to run with NODE_ENV=production. The sandbox is for local development only.');
  process.exit(1);
}

function sandboxEnv(uri) {
  return {
    SAPHRON_SKIP_DOTENV: '1', NODE_ENV: 'development', PORT: String(PORT), MONGODB_URI: uri,
    DEMO_MODE: 'true', ALLOW_SELF_SIGNUP: 'true', FIELD_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'), FIELD_ENCRYPTION_KEYS: '',
    AUDIT_SALT: crypto.randomBytes(16).toString('hex'), CLIENT_ORIGIN: `http://localhost:${PORT}`, APP_URL: `http://localhost:${PORT}`,
    BOOTSTRAP_ADMIN_EMAILS: `admin@${DOMAIN}`, DEMO_ACCOUNTS: [...SANDBOX_ACCOUNTS.map((a) => a.email), SIGNUP_DEMO, ...MEMBER_DEMOS].join(','),
    PLATFORM_OWNER_EMAILS: OWNER_DEMO,
    FIREBASE_SA_PATH: '/nonexistent/sandbox-no-firebase.json', FIREBASE_PROJECT_ID: '', FIREBASE_CLIENT_EMAIL: '', FIREBASE_PRIVATE_KEY: '',
    SMTP_HOST: '', RESEND_API_KEY: '', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', STAFF_SSO_REQUIRED: 'false',
  };
}

async function waitForDb(mongoose) {
  while (mongoose.connection.readyState !== 1) await new Promise((r) => { setTimeout(r, 100); });
}

async function seedDemoSchool() {
  const mongoose = (await import('mongoose')).default;
  await waitForDb(mongoose);
  const { default: User } = await import('../src/models/User.js');
  const { runOnboarding } = await import('../src/services/onboarding/index.js');
  const admin = await User.create({ email: `admin@${DOMAIN}`, displayName: 'Sam Admin', role: 'admin', bootstrapOwner: true });
  await runOnboarding(admin, {
    org: { name: 'Sandbox Elementary', type: 'school', emailDomain: DOMAIN, timezone: 'America/New_York' },
    classrooms: [{ name: 'Room 1', gradeLevel: '3', teacherEmail: `teacher@${DOMAIN}` }],
    people: SANDBOX_ACCOUNTS.filter((a) => a.role !== 'admin'),
  }, { req: { user: admin } });
}

function printHelp() {
  const base = `http://localhost:${PORT}`;
  console.log(`\n[sandbox] Ready (in-memory database, wiped when you stop it).
  App:      ${base}/app
  Landing:  ${base}/
  Health:   ${base}/api/health
Sign in with a demo account (DEMO_MODE): on the sign-in page pick an account, or call the API with
  Authorization: Bearer demo:<email>
Accounts: ${SANDBOX_ACCOUNTS.map((a) => `${a.email} (${a.role})`).join(', ')}
New self-signup (general account; age check, then a parent code can join the school): ${SIGNUP_DEMO}
General accounts (age check on first sign-in): ${MEMBER_DEMOS.join(', ')} (${OWNER_DEMO} is the platform owner)
Stop with Ctrl+C.\n`);
}

async function main() {
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  const mongod = await MongoMemoryServer.create();
  Object.assign(process.env, sandboxEnv(mongod.getUri('saphron_sandbox')));
  const stop = () => mongod.stop().catch(() => {});
  process.once('exit', stop);
  await import('../src/index.js');
  await seedDemoSchool();
  printHelp();
}

main().catch((err) => {
  console.error(`[sandbox] failed to start: ${err.name}: ${err.message}`);
  process.exit(1);
});
