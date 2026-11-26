import http from 'node:http';
import mongoose from 'mongoose';
import { env } from './config/env.js';
import { connectWithRetry, disconnectDB } from './config/db.js';
import { initFirebase, firebaseKeyFileExists, hasFirebaseEnvCredentials } from './config/firebase.js';
import { isMailConfigured } from './utils/mailer.js';
import { checkBootstrapReadiness } from './services/accounts/provision.js';
import { createApp } from './app.js';
import { initRealtime } from './realtime/index.js';
import { enforceBootConfig } from './config/guards.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;
let shuttingDown = false;

process.on('unhandledRejection', (reason) => {
  // Logged without payloads (no PII); the process keeps serving (fire-and-forget work is isolated).
  console.error(`[process] unhandled promise rejection: ${reason?.name || 'Error'}: ${String(reason?.message || reason).slice(0, 200)}`);
});

process.on('uncaughtException', (err) => {
  console.error('[process] uncaught exception - exiting so the platform restarts cleanly:', err);
  process.exit(1);
});

function closeHttp(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

function installShutdown(server, io) {
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] ${signal} received, shutting down...`);
    setTimeout(() => {
      console.error('[server] forced exit after shutdown timeout');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();
    try {
      await new Promise((resolve) => { io.close(() => resolve()); });
      await closeHttp(server);
      if (mongoose.connection.readyState !== 0) await disconnectDB();
      console.log('[server] shutdown complete');
      process.exit(0);
    } catch (err) {
      console.error('[server] error during shutdown:', err);
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

/** Everything the boot guards look at (no secrets are logged, only problems). */
function bootConfig() {
  return {
    ...env,
    firebaseConfigured: env.demoMode || firebaseKeyFileExists() || hasFirebaseEnvCredentials(),
    mailConfigured: isMailConfigured(),
  };
}

function start() {
  if (!enforceBootConfig(bootConfig())) return;
  initFirebase();
  const app = createApp();
  const server = http.createServer(app);
  const io = initRealtime(server);
  installShutdown(server, io);
  server.listen(env.port, () => {
    console.log(`[server] Saphron Sua listening on port ${env.port} (demoMode=${env.demoMode})`);
    console.log(`[server] Landing at "/", app at "/app"`);
  });
  // The HTTP server is already listening; the DB connects (and retries) in the background.
  connectWithRetry().then((conn) => (conn ? checkBootstrapReadiness() : null));
}

start();
