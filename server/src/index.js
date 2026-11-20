import http from 'node:http';
import mongoose from 'mongoose';
import { env } from './config/env.js';
import { connectWithRetry, disconnectDB } from './config/db.js';
import { initFirebase } from './config/firebase.js';
import { createApp, LANDING_DIR, WEB_DIR } from './app.js';
import { initRealtime } from './realtime/index.js';
import { enforceBootConfig } from './config/guards.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;
let shuttingDown = false;

process.on('unhandledRejection', (reason) => {
  console.error('[process] unhandled promise rejection:', reason);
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

function start() {
  if (!enforceBootConfig(env)) return;
  initFirebase();
  const app = createApp();
  const server = http.createServer(app);
  const io = initRealtime(server);
  installShutdown(server, io);
  server.listen(env.port, () => {
    console.log(`[server] Saphron Sua running on http://localhost:${env.port} (demoMode=${env.demoMode})`);
    console.log(`[server] Landing at "/"  (${LANDING_DIR})`);
    console.log(`[server] App at "/app"   (${WEB_DIR})`);
  });
  // The HTTP server is already listening; the DB connects (and retries) in the background.
  connectWithRetry();
}

start();
