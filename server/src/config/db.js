import mongoose from 'mongoose';
import { env } from './env.js';

const SERVER_SELECTION_TIMEOUT_MS = 8000;
const RETRY_BASE_MS = 1000;
const RETRY_CAP_MS = 30_000;

const STATES = { 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnected' };

let listenersAttached = false;
let stopRequested = false;

function attachConnectionLogging() {
  if (listenersAttached) return;
  listenersAttached = true;
  const conn = mongoose.connection;
  conn.on('error', (err) => console.error('[db] connection error:', err.message));
  conn.on('disconnected', () => console.warn('[db] disconnected from MongoDB'));
  conn.on('reconnected', () => console.log('[db] reconnected to MongoDB'));
}

/** Single connection attempt (used by the seed script and tests). Throws on failure. */
export async function connectDB(uri = env.mongoUri) {
  mongoose.set('strictQuery', true);
  attachConnectionLogging();
  await mongoose.connect(uri, { serverSelectionTimeoutMS: SERVER_SELECTION_TIMEOUT_MS });
  console.log('[db] connected to MongoDB');
  return mongoose.connection;
}

export const retryDelayMs = (attempt) => Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_CAP_MS);

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });

/**
 * Keep trying to connect with exponential backoff (capped at 30s). Never throws,
 * so a slow/unavailable database cannot crash the process at boot.
 */
export async function connectWithRetry(uri = env.mongoUri) {
  stopRequested = false;
  for (let attempt = 0; !stopRequested; attempt += 1) {
    try {
      console.log(`[db] connection attempt ${attempt + 1}...`);
      return await connectDB(uri);
    } catch (err) {
      const delay = retryDelayMs(attempt);
      console.error(`[db] attempt ${attempt + 1} failed: ${err.message}. Retrying in ${Math.round(delay / 1000)}s.`);
      await wait(delay);
    }
  }
  return null;
}

export function dbState() {
  return STATES[mongoose.connection.readyState] || 'disconnected';
}

export async function disconnectDB() {
  stopRequested = true;
  await mongoose.disconnect();
}
