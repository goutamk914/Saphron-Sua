import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';

import { env, isProd, corsOrigin } from './config/env.js';
import { dbState } from './config/db.js';
import routes from './routes/index.js';
import { errorHandler } from './middleware/error.js';
import { requireDb } from './middleware/dbReady.js';
// Register all models with Mongoose.
import './models/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// The marketing/landing site is served at "/"; the app is served at "/app".
export const WEB_DIR = path.join(__dirname, '..', '..', 'web');
export const LANDING_DIR = path.join(__dirname, '..', '..', 'landing');
const RATE_WINDOW_MS = 60_000;

// Production access log: like "combined" but with the path only - query strings can
// carry search terms (names) and ids, so they are never logged.
morgan.token('path-only', (req) => String(req.originalUrl || req.url || '').split('?')[0]);
export const PROD_LOG_FORMAT = ':remote-addr - [:date[clf]] ":method :path-only HTTP/:http-version" :status :res[content-length] - :response-time ms';

function mountStatic(app) {
  app.use('/app', express.static(WEB_DIR, { index: 'index.html', extensions: ['html'] }));
  // SPA fallback for the app (hash router).
  app.use('/app', (_req, res) => res.sendFile(path.join(WEB_DIR, 'index.html')));
  app.use(express.static(LANDING_DIR, { index: 'index.html', extensions: ['html'] }));
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    return res.sendFile(path.join(LANDING_DIR, 'index.html'));
  });
}

/**
 * Build the Express app (no listening). Options:
 *  - rateLimitMax: requests per minute per IP on /api (default env RATE_LIMIT_MAX or 300)
 *  - logRequests: morgan access logging (default true)
 */
export function createApp({ rateLimitMax = env.rateLimitMax, logRequests = true } = {}) {
  const app = express();
  app.set('trust proxy', 1);
  // CSP disabled (Firebase SDK from gstatic, Google fonts). COOP/COEP/CORP relaxed
  // so the Firebase sign-in popups keep working.
  app.use(helmet({
    contentSecurityPolicy: false, crossOriginOpenerPolicy: false, crossOriginEmbedderPolicy: false, crossOriginResourcePolicy: false,
  }));
  app.use(cors({ origin: corsOrigin(), credentials: true }));
  app.use(express.json({ limit: '2mb' }));
  if (logRequests) app.use(morgan(isProd ? PROD_LOG_FORMAT : 'dev'));
  app.use('/api', rateLimit({ windowMs: RATE_WINDOW_MS, max: rateLimitMax, standardHeaders: true, legacyHeaders: false }));

  app.get('/api/health', (_req, res) => res.json({ ok: true, db: dbState(), time: new Date().toISOString() }));
  app.use('/api', requireDb);
  app.use('/api', routes);
  // 404 for unknown API routes (before static so /api never falls through to HTML).
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  mountStatic(app);
  app.use(errorHandler);
  return app;
}
