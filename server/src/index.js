import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';

import { env, isProd } from './config/env.js';
import { connectDB } from './config/db.js';
import { initFirebase } from './config/firebase.js';
import routes from './routes/index.js';
import { errorHandler } from './middleware/error.js';
// Register all models with Mongoose on boot.
import './models/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// The marketing/landing site is served at "/"; the app is served at "/app".
const WEB_DIR = path.join(__dirname, '..', '..', 'web');      // the app (served at /app)
const LANDING_DIR = path.join(__dirname, '..', '..', 'landing'); // the launch site (served at /)

async function bootstrap() {
  initFirebase();
  await connectDB();

  const app = express();
  app.set('trust proxy', 1);

  // Sensible security headers. CSP is disabled because the frontend loads the
  // Firebase SDK from gstatic and fonts from Google; lock this down per-source
  // before a real production launch.
  // NOTE: Cross-Origin-Opener-Policy must NOT be 'same-origin' or it severs the
  // Firebase sign-in popup (causes a false "popup-closed-by-user" error). We relax
  // COOP/COEP/CORP so the Google/Microsoft popups and the gstatic SDK work.
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginOpenerPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: false,
    })
  );
  app.use(cors({ origin: env.clientOrigin === '*' ? true : env.clientOrigin.split(','), credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use(morgan(isProd ? 'combined' : 'dev'));

  // Basic rate limiting to blunt abuse (API only).
  app.use('/api', rateLimit({ windowMs: 60_000, max: 300, standardHeaders: true, legacyHeaders: false }));

  app.get('/api/health', (_req, res) => res.json({ ok: true, demoMode: env.demoMode, time: new Date().toISOString() }));
  app.use('/api', routes);

  // 404 for unknown API routes (before static so /api never falls through to HTML).
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  // ---- The APP lives under /app (same origin as the API) ----
  app.use('/app', express.static(WEB_DIR, { index: 'index.html', extensions: ['html'] }));
  // SPA fallback for the app (hash router): any /app or /app/* that isn't a static
  // file returns the app shell. Using app.use (not a '*' pattern) is version-proof.
  app.use('/app', (_req, res) => res.sendFile(path.join(WEB_DIR, 'index.html')));

  // ---- The LANDING site lives at the root ----
  app.use(express.static(LANDING_DIR, { index: 'index.html', extensions: ['html'] }));
  // Anything else (non-API, non-app) serves the landing page.
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    res.sendFile(path.join(LANDING_DIR, 'index.html'));
  });

  app.use(errorHandler);

  app.listen(env.port, () => {
    console.log(`[server] Saphron Sua running on http://localhost:${env.port} (demoMode=${env.demoMode})`);
    console.log(`[server] Landing at "/"  (${LANDING_DIR})`);
    console.log(`[server] App at "/app"   (${WEB_DIR})`);
  });
}

bootstrap().catch((err) => {
  console.error('[server] failed to start:', err);
  process.exit(1);
});
