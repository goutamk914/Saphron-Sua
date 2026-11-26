import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import morgan from 'morgan';

import { env, isProd, corsOrigin } from './config/env.js';
import routes from './routes/index.js';
import { errorHandler } from './middleware/error.js';
import { requireDb } from './middleware/dbReady.js';
import { securityHeaders, noStore } from './http/securityHeaders.js';
import { healthHandler } from './http/health.js';
import { cspReportRouter } from './http/cspReport.js';
import { requestId } from './http/requestId.js';
import { ipLimiter, cspReportLimiter, setLimits } from './http/rateLimits.js';
// Register all models with Mongoose.
import './models/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// The marketing/landing site is served at "/"; the app is served at "/app".
export const WEB_DIR = path.join(__dirname, '..', '..', 'web');
export const LANDING_DIR = path.join(__dirname, '..', '..', 'landing');
export const JSON_LIMIT = '100kb';
export const BULK_JSON_LIMIT = '2mb';
const BULK_PATHS = ['/api/admin/onboarding', '/api/admin/roster/import'];

// Production access log: like "combined" but with the path only - query strings can
// carry search terms (names) and ids, so they are never logged.
morgan.token('path-only', (req) => String(req.originalUrl || req.url || '').split('?')[0]);
export const PROD_LOG_FORMAT = ':remote-addr - [:date[clf]] ":method :path-only HTTP/:http-version" :status :res[content-length] - :response-time ms';

function mountStatic(app) {
  const noCacheWorker = (res, filePath) => {
    if (filePath.endsWith(`${path.sep}sw.js`)) res.setHeader('Cache-Control', 'no-cache');
  };
  app.use('/app', express.static(WEB_DIR, { index: 'index.html', extensions: ['html'], setHeaders: noCacheWorker }));
  // SPA fallback for the app (hash router).
  app.use('/app', (_req, res) => res.sendFile(path.join(WEB_DIR, 'index.html')));
  app.use(express.static(LANDING_DIR, { index: 'index.html', extensions: ['html'] }));
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    return res.sendFile(path.join(LANDING_DIR, 'index.html'));
  });
}

/** Rate limit (before any body parsing), cache/CORS headers and body parsers for /api. */
function mountApiPreamble(app, logRequests) {
  app.use('/api', ipLimiter);
  app.use('/api', noStore);
  // The app is same-origin; only explicitly configured origins get CORS, never with credentials.
  app.use('/api', cors({ origin: corsOrigin(), credentials: false }));
  app.use('/api/csp-report', cspReportRouter(cspReportLimiter));
  for (const p of BULK_PATHS) app.use(p, express.json({ limit: BULK_JSON_LIMIT }));
  app.use(express.json({ limit: JSON_LIMIT }));
  if (logRequests) app.use(morgan(isProd ? PROD_LOG_FORMAT : 'dev'));
}

/**
 * Build the Express app (no listening). Options:
 *  - limits: rate-limit overrides (see http/rateLimits.js), e.g. { ip: 1e6, user: 1e6 }
 *  - rateLimitMax: legacy shorthand for limits.ip
 *  - logRequests: morgan access logging (default true)
 */
export function createApp({ limits = {}, rateLimitMax, logRequests = true } = {}) {
  setLimits(rateLimitMax === undefined ? limits : { ip: rateLimitMax, ...limits });
  const app = express();
  // Render terminates TLS at exactly one proxy hop in front of the service, so the client
  // IP is the last X-Forwarded-For entry (trust proxy = 1). If a CDN is ever put in front
  // of Render, raise TRUST_PROXY to the number of proxy hops.
  app.set('trust proxy', env.trustProxy);
  app.set('etag', false);
  app.disable('x-powered-by');
  app.use(requestId);
  app.use(securityHeaders());
  mountApiPreamble(app, logRequests);

  app.get('/api/health', healthHandler);
  app.use('/api', requireDb);
  app.use('/api', routes);
  // 404 for unknown API routes (before static so /api never falls through to HTML).
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  mountStatic(app);
  app.use(errorHandler);
  return app;
}
