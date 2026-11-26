/**
 * Seed script — idempotent and NON-destructive by default.
 *
 * Running `npm run seed` will:
 *   - ensure the owner admin account exists (created if missing, never duplicated), and
 *   - ensure the badge catalog exists (upserted by key).
 * It will NOT delete users, messages, tickets, or anything else, so accounts and
 * conversations persist across restarts and re-seeds.
 *
 * To wipe everything and start clean, run:  npm run seed -- --fresh
 * (All real data — accounts, messages, tickets — lives in MongoDB Atlas and
 *  persists between server restarts automatically; only --fresh clears it.)
 */
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { connectDB, disconnectDB } from '../config/db.js';
import { freshWipeProblem, seedOwner } from './guard.js';

import User from '../models/User.js';
import School from '../models/School.js';
import Classroom from '../models/Classroom.js';
import Message, { Conversation } from '../models/Message.js';
import Ticket from '../models/Ticket.js';
import Event from '../models/Event.js';
import DocumentModel from '../models/Document.js';
import Survey from '../models/Survey.js';
import Reward, { Badge } from '../models/Reward.js';
import Notification from '../models/Notification.js';
import SafetyAlert from '../models/SafetyAlert.js';
import AuditLog from '../models/AuditLog.js';
import DeletionRequest from '../models/DeletionRequest.js';
import SurveyResponse, { SurveyReceipt } from '../models/SurveyResponse.js';

// The owner admin comes from BOOTSTRAP_ADMIN_EMAILS (+ optional SEED_OWNER_NAME); no address lives in the repo.
const OWNER_ADMIN = seedOwner(env.bootstrapAdminEmails, process.env.SEED_OWNER_NAME);

const BADGES = [
  { key: 'kindness', label: 'Kindness Star', description: 'Being kind to classmates', icon: 'heart', color: 'grape', points: 10 },
  { key: 'reader', label: 'Super Reader', description: 'Great reading progress', icon: 'book-open', color: 'sky', points: 15 },
  { key: 'helper', label: 'Class Helper', description: 'Helping the teacher and friends', icon: 'hand-helping', color: 'grass', points: 10 },
  { key: 'math', label: 'Math Whiz', description: 'Excellent math work', icon: 'calculator', color: 'saffron', points: 15 },
  { key: 'attendance', label: 'Perfect Attendance', description: 'Here every day this week', icon: 'calendar-check', color: 'sun', points: 20 },
];

async function run() {
  const fresh = process.argv.includes('--fresh');
  if (fresh) {
    const problem = freshWipeProblem({ nodeEnv: env.nodeEnv, uri: env.mongoUri, argv: process.argv });
    if (problem) {
      console.error(`[seed] ${problem}`);
      process.exit(1);
    }
  }
  await connectDB();

  if (fresh) {
    console.log('[seed] --fresh: wiping ALL collections...');
    await Promise.all([
      User.deleteMany({}), School.deleteMany({}), Classroom.deleteMany({}),
      Message.deleteMany({}), Conversation.deleteMany({}), Ticket.deleteMany({}),
      Event.deleteMany({}), DocumentModel.deleteMany({}), Survey.deleteMany({}), SurveyResponse.deleteMany({}), SurveyReceipt.deleteMany({}),
      Reward.deleteMany({}), Badge.deleteMany({}), Notification.deleteMany({}), SafetyAlert.deleteMany({}),
      DeletionRequest.deleteMany({}), AuditLog.collection.deleteMany({}),
      mongoose.connection.db.collection('uploads.files').deleteMany({}), mongoose.connection.db.collection('uploads.chunks').deleteMany({}),
    ]);
  }

  // Ensure the owner admin exists (upsert by email; never duplicated, never overwrites role changes).
  if (!OWNER_ADMIN) {
    console.log('[seed] BOOTSTRAP_ADMIN_EMAILS is unset: no owner admin created (the first allow-listed sign-in becomes admin).');
  } else if (await User.exists({ email: OWNER_ADMIN.email })) {
    console.log('[seed] owner admin already present.');
  } else {
    await User.create({ email: OWNER_ADMIN.email, displayName: OWNER_ADMIN.displayName, role: 'admin' });
    console.log('[seed] created the owner admin from BOOTSTRAP_ADMIN_EMAILS.');
  }

  // Ensure badge catalog exists (upsert by key; preserves any edits you make).
  for (const b of BADGES) {
    await Badge.updateOne({ key: b.key }, { $setOnInsert: b }, { upsert: true });
  }
  console.log('[seed] badge catalog ensured.');

  const counts = {
    users: await User.countDocuments(),
    conversations: await Conversation.countDocuments(),
    messages: await Message.countDocuments(),
  };
  console.log(`[seed] Done. Persisted totals -> users: ${counts.users}, conversations: ${counts.conversations}, messages: ${counts.messages}`);

  await disconnectDB();
  process.exit(0);
}

run().catch(async (err) => {
  console.error(`[seed] failed: ${err.name}: ${err.message}`);
  try { await mongoose.disconnect(); } catch { /* noop */ }
  process.exit(1);
});
