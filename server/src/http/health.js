import { dbState } from '../config/db.js';

// Render routes traffic only to instances whose health check passes. During the first
// minute after boot (and while Mongo is reconnecting inside that window) we still answer
// 200 so a deploy is not failed by a slow first connection; afterwards a disconnected
// database answers 503 so Render stops sending traffic to a broken instance.
export const HEALTH_GRACE_MS = 60_000;
const bootedAt = Date.now();

/**
 * Pure health decision.
 * @returns {{ status: number, body: { ok: boolean, db: string } }}
 */
export function healthStatus(state, uptimeMs, graceMs = HEALTH_GRACE_MS) {
  if (state === 'connected') return { status: 200, body: { ok: true, db: 'connected' } };
  if (uptimeMs < graceMs) return { status: 200, body: { ok: true, db: 'connecting' } };
  return { status: 503, body: { ok: false, db: state } };
}

export function healthHandler(_req, res) {
  const { status, body } = healthStatus(dbState(), Date.now() - bootedAt);
  if (status === 503) res.set('Retry-After', '5');
  res.status(status).json(body);
}
