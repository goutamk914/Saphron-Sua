// Field-encryption keyring parsing (pure; shared by config/guards.js and utils/crypto.js).
const FIELD_KEY_RE = /^[0-9a-f]{64}$/i;
const PLACEHOLDER_KEY_RE = /^0{64}$/;
const KEY_ID_RE = /^[A-Za-z0-9_-]{1,16}$/;
export const LEGACY_KEY_ID = 'k1';

/** A field key must be 64 hex characters (32 bytes). */
export const isValidFieldKey = (hex) => typeof hex === 'string' && FIELD_KEY_RE.test(hex);
export const isPlaceholderKey = (hex) => PLACEHOLDER_KEY_RE.test(String(hex || ''));

/**
 * Parse FIELD_ENCRYPTION_KEYS ("id1:hex,id2:hex"; first = active), falling back to
 * FIELD_ENCRYPTION_KEY as id "k1".
 * @returns {{ keys: {id: string, hex: string}[], error: string|null }}
 */
export function parseKeyring({ fieldEncryptionKeys = '', fieldEncryptionKey = '' } = {}) {
  const raw = String(fieldEncryptionKeys || '').trim();
  if (!raw) {
    if (!fieldEncryptionKey) return { keys: [], error: 'FIELD_ENCRYPTION_KEY is missing.' };
    if (!isValidFieldKey(fieldEncryptionKey)) return { keys: [], error: 'FIELD_ENCRYPTION_KEY is invalid (expected 64 hex characters).' };
    return { keys: [{ id: LEGACY_KEY_ID, hex: fieldEncryptionKey }], error: null };
  }
  const keys = [];
  for (const entry of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    const [id, hex] = entry.split(':');
    if (!KEY_ID_RE.test(id || '') || !isValidFieldKey(hex)) {
      return { keys: [], error: 'FIELD_ENCRYPTION_KEYS must look like "k2:<64 hex>,k1:<64 hex>".' };
    }
    if (keys.some((k) => k.id === id)) return { keys: [], error: `FIELD_ENCRYPTION_KEYS repeats key id "${id}".` };
    keys.push({ id, hex });
  }
  return { keys, error: null };
}

/** First problem with the keyring for boot guards, or null. */
export function keyringProblem(cfg) {
  const { keys, error } = parseKeyring(cfg);
  if (error) return error;
  if (keys.some((k) => isPlaceholderKey(k.hex))) return 'A field encryption key is the all-zero placeholder from .env.example.';
  return null;
}
