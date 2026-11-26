import express from 'express';

// CSP violation reports (report-uri and Reporting API). Logs one short line with the
// directive and the blocked origin only: no paths, query strings, user ids or IPs.
export const CSP_REPORT_BYTES = '8kb';
const REPORT_TYPES = ['application/csp-report', 'application/reports+json', 'application/json'];
const FIELD_MAX = 80;

const originOf = (uri) => {
  const v = String(uri || '');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return v.slice(0, FIELD_MAX) || 'unknown';
  try {
    return new URL(v).origin.slice(0, FIELD_MAX);
  } catch {
    return 'invalid-uri';
  }
};

/** Normalize both report formats to [{ directive, blocked }] (pure; exported for tests). */
export function summarizeCspReport(body) {
  const items = Array.isArray(body) ? body.map((r) => r?.body || {}) : [body?.['csp-report'] || {}];
  return items.slice(0, 10).map((r) => ({
    directive: String(r['effective-directive'] || r.effectiveDirective || r['violated-directive'] || 'unknown').slice(0, FIELD_MAX),
    blocked: originOf(r['blocked-uri'] || r.blockedURL),
  }));
}

export function cspReportRouter(limiter) {
  const router = express.Router();
  router.post('/', limiter, express.json({ type: REPORT_TYPES, limit: CSP_REPORT_BYTES }), (req, res) => {
    for (const { directive, blocked } of summarizeCspReport(req.body)) console.warn(`[csp] blocked ${directive} ${blocked}`);
    res.status(204).end();
  });
  return router;
}
