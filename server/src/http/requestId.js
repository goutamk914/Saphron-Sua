import crypto from 'node:crypto';

const INCOMING_RE = /^[A-Za-z0-9-]{8,64}$/;

/** X-Request-Id on every response (reuses a well-formed incoming id from the proxy). */
export function requestId(req, res, next) {
  const incoming = req.get('x-request-id');
  req.id = incoming && INCOMING_RE.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
}
