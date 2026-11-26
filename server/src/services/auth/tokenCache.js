import { sha256Hex } from '../../utils/crypto.js';

// Bounded LRU of verified Firebase ID tokens, keyed by sha256(token) (the token itself is
// never stored). An entry lives until min(token exp, now + 5 min). The revocation check
// (a network call to Firebase) runs the first time a token is seen and on every socket
// handshake; deactivation still blocks on every request through the DB user check.
export const TOKEN_CACHE_MAX = 5000;
export const TOKEN_CACHE_TTL_MS = 5 * 60 * 1000;
const MS_PER_SECOND = 1000;

/**
 * @param {{ max?: number, ttlMs?: number, now?: () => number }} [opts]
 */
export function createTokenCache({ max = TOKEN_CACHE_MAX, ttlMs = TOKEN_CACHE_TTL_MS, now = Date.now } = {}) {
  const entries = new Map(); // hash -> { identity, expiresAt }
  return {
    get(token) {
      const key = sha256Hex(token);
      const hit = entries.get(key);
      if (!hit) return null;
      entries.delete(key);
      if (hit.expiresAt <= now()) return null;
      entries.set(key, hit); // move to most-recent
      return hit.identity;
    },
    set(token, identity) {
      const expMs = typeof identity.exp === 'number' ? identity.exp * MS_PER_SECOND : Infinity;
      const expiresAt = Math.min(expMs, now() + ttlMs);
      if (expiresAt <= now()) return;
      const key = sha256Hex(token);
      entries.delete(key);
      if (entries.size >= max) entries.delete(entries.keys().next().value);
      entries.set(key, { identity, expiresAt });
    },
    clear: () => entries.clear(),
    size: () => entries.size,
  };
}

/**
 * Wrap a verifier `verify(token, checkRevoked) -> identity` with the cache.
 * `forceRevocationCheck` (socket handshakes) always calls Firebase with checkRevoked=true.
 */
export function createCachedVerifier(verify, cache = createTokenCache()) {
  return async (token, { forceRevocationCheck = false } = {}) => {
    if (!forceRevocationCheck) {
      const hit = cache.get(token);
      if (hit) return hit;
    }
    const identity = await verify(token, true);
    cache.set(token, identity);
    return identity;
  };
}
