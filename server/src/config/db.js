import mongoose from 'mongoose';
import { env } from './env.js';

const SERVER_SELECTION_TIMEOUT_MS = 8000;
const RETRY_BASE_MS = 1000;
const RETRY_CAP_MS = 30_000;

const STATES = { 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnected' };

let listenersAttached = false;
let stopRequested = false;

/** Host part of a Mongo URI without credentials, path or query (never logs the password). */
export function uriHost(uri) {
  const m = /^mongodb(?:\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)/i.exec(String(uri || ''));
  return m ? m[1] : 'unknown host';
}

const DNS_RE = /ENOTFOUND|querySrv|EAI_AGAIN|getaddrinfo/i;
const AUTH_RE = /auth(entication)? failed|bad auth|not authorized|AuthenticationFailed/i;
const TIMEOUT_RE = /timed out|ETIMEDOUT|Server selection timed out|ECONNREFUSED|ReplicaSetNoPrimary/i;

/**
 * One clear, actionable line for a connection error. Never includes the URI or password.
 * @returns {{ kind: 'dns'|'auth'|'network'|'other', message: string }}
 */
export function classifyDbError(err, uri) {
  const text = `${err?.name || ''} ${err?.code || ''} ${err?.message || ''} ${err?.reason?.type || ''}`;
  const host = uriHost(uri);
  if (DNS_RE.test(text)) {
    return { kind: 'dns', message: `MongoDB cluster host '${host}' does not exist. The Atlas cluster may have been deleted or the MONGODB_URI is wrong. Get a fresh connection string from Atlas -> Connect -> Drivers.` };
  }
  if (AUTH_RE.test(text)) {
    return { kind: 'auth', message: `Atlas rejected the username/password for '${host}'. Check the database user (Atlas -> Database Access) and the password in MONGODB_URI (URL-encode special characters).` };
  }
  if (TIMEOUT_RE.test(text)) {
    return { kind: 'network', message: `Could not reach '${host}' in time. Atlas Network Access may be blocking this IP (Atlas -> Network Access), or the cluster is paused.` };
  }
  return { kind: 'other', message: `MongoDB connection to '${host}' failed (${err?.name || 'Error'}).` };
}

function attachConnectionLogging() {
  if (listenersAttached) return;
  listenersAttached = true;
  const conn = mongoose.connection;
  conn.on('error', (err) => console.error(`[db] connection error: ${classifyDbError(err, env.mongoUri).message}`));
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
      console.error(`[db] attempt ${attempt + 1} failed: ${classifyDbError(err, uri).message} Retrying in ${Math.round(delay / 1000)}s.`);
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
