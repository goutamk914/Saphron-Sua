import helmet from 'helmet';
import { env, isProd } from '../config/env.js';

// Content-Security-Policy and companion headers. Enforced (not report-only), no hashes and
// no 'unsafe-inline' for scripts: the web app has no inline scripts. Inline *style attributes*
// are allowed via style-src-attr only (CSSOM writes are never blocked; Firebase's popup UI
// sets style attributes).
export const FIREBASE_SDK = 'https://www.gstatic.com/firebasejs/10.12.5/';
export const CSP_REPORT_PATH = '/api/csp-report';
const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()';
const HSTS_SECONDS = 365 * 24 * 60 * 60;

const authDomainOrigin = () => `https://${String(env.firebaseAuthDomain).replace(/^https?:\/\//, '').replace(/\/.*$/, '')}`;

function baseDirectives() {
  return {
    'default-src': ["'self'"],
    'base-uri': ["'self'"],
    'object-src': ["'none'"],
    'frame-ancestors': ["'none'"],
    'form-action': ["'self'"],
    'img-src': ["'self'", 'data:', 'blob:'],
    'font-src': ["'self'", 'https://fonts.gstatic.com'],
    'style-src': ["'self'", 'https://fonts.googleapis.com'],
    'style-src-attr': ["'unsafe-inline'"],
    'worker-src': ["'self'"],
    'manifest-src': ["'self'"],
    'report-uri': [CSP_REPORT_PATH],
    'report-to': ['csp'],
    ...(isProd ? { 'upgrade-insecure-requests': [] } : {}),
  };
}

/** Directives for /app and /api (Firebase Auth popup/redirect needs gstatic, apis.google.com and the auth domain). */
export function appDirectives() {
  const base = baseDirectives();
  return {
    ...base,
    'script-src': ["'self'", FIREBASE_SDK, 'https://apis.google.com'],
    'connect-src': ["'self'", 'wss:', 'https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com',
      'https://www.googleapis.com', 'https://apis.google.com'],
    'frame-src': [authDomainOrigin(), 'https://accounts.google.com', 'https://apis.google.com'],
    'img-src': [...base['img-src'], 'https://lh3.googleusercontent.com', 'https://graph.microsoft.com'],
  };
}

/** Directives for the landing page at "/" (no Firebase, nothing framed). */
export function landingDirectives() {
  return { ...baseDirectives(), 'script-src': ["'self'"], 'connect-src': ["'self'"], 'frame-src': ["'none'"] };
}

const helmetFor = (directives) => helmet({
  contentSecurityPolicy: { useDefaults: false, directives },
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  crossOriginResourcePolicy: { policy: 'same-site' },
  referrerPolicy: { policy: 'no-referrer' },
  frameguard: { action: 'deny' },
  strictTransportSecurity: isProd ? { maxAge: HSTS_SECONDS, includeSubDomains: true } : false,
});

const isAppOrApi = (p) => p === '/app' || p.startsWith('/app/') || p === '/api' || p.startsWith('/api/');

/** One middleware choosing the app/API or landing policy by path, plus headers helmet does not set. */
export function securityHeaders() {
  const appHelmet = helmetFor(appDirectives());
  const landingHelmet = helmetFor(landingDirectives());
  return (req, res, next) => {
    res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
    res.setHeader('Report-To', JSON.stringify({ group: 'csp', max_age: 10_886_400, endpoints: [{ url: CSP_REPORT_PATH }] }));
    res.setHeader('Reporting-Endpoints', `csp="${CSP_REPORT_PATH}"`);
    if (isAppOrApi(req.path)) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    return (isAppOrApi(req.path) ? appHelmet : landingHelmet)(req, res, next);
  };
}

/** API responses carry children's data: never cache them anywhere. */
export function noStore(_req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  next();
}
