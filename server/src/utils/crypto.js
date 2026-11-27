import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { parseKeyring, LEGACY_KEY_ID } from '../config/keyring.js';

// AES-256-GCM field-level encryption for sensitive text stored at rest.
// Format v2: "v2:<keyId>:<iv>:<tag>:<ciphertext>" (base64 parts) with AAD = "<collection>.<field>",
// so a ciphertext cannot be moved to a different field/collection. Legacy rows are
// "<iv>:<tag>:<ciphertext>" without AAD, decrypted with key "k1" (FIELD_ENCRYPTION_KEY).
// Keyring: FIELD_ENCRYPTION_KEYS="k2:<hex>,k1:<hex>" (first = active), see docs/SECURITY_PLAN.md.
const ALGO = 'aes-256-gcm';
const VERSION = 'v2';
const IV_BYTES = 12;
const IP_HASH_CONTEXT = 'saphron-ip-hash-v1';

let keyringCache = null;
let decryptFailures = 0;

function keyring() {
  if (keyringCache) return keyringCache;
  const { keys } = parseKeyring(env);
  keyringCache = { active: keys[0] || null, byId: new Map(keys.map((k) => [k.id, Buffer.from(k.hex, 'hex')])) };
  return keyringCache;
}

/** Tests/rotation tooling: re-read the keyring after changing env values. */
export function resetKeyring() {
  keyringCache = null;
  ipKeyCache = null;
}

export const canEncrypt = () => keyring().active !== null;
export const activeKeyId = () => keyring().active?.id || null;
export const decryptFailureCount = () => decryptFailures;

const aadFor = (aad) => (aad ? Buffer.from(String(aad), 'utf8') : null);

/**
 * @param {string} plaintext
 * @param {string} [aad] "<collection>.<field>", e.g. "messages.body"
 * @returns {{ value: string, encrypted: boolean }}
 */
export function encrypt(plaintext, aad) {
  const { active, byId } = keyring();
  if (!active) return { value: plaintext, encrypted: false };
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGO, byId.get(active.id), iv);
  const aadBuf = aadFor(aad);
  if (aadBuf) cipher.setAAD(aadBuf);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const parts = [VERSION, active.id, iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')];
  return { value: parts.join(':'), encrypted: true };
}

function parseStored(value) {
  const parts = String(value).split(':');
  if (parts[0] === VERSION && parts.length === 5) return { keyId: parts[1], iv: parts[2], tag: parts[3], data: parts[4], versioned: true };
  if (parts.length === 3) return { keyId: LEGACY_KEY_ID, iv: parts[0], tag: parts[1], data: parts[2], versioned: false };
  return null;
}

function openWith(key, stored, aad) {
  const decipher = crypto.createDecipheriv(ALGO, key, Buffer.from(stored.iv, 'base64'));
  const aadBuf = stored.versioned ? aadFor(aad) : null;
  if (aadBuf) decipher.setAAD(aadBuf);
  decipher.setAuthTag(Buffer.from(stored.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(stored.data, 'base64')), decipher.final()]).toString('utf8');
}

/**
 * @param {string} value stored value
 * @param {boolean} encrypted flag stored next to the value
 * @param {string} [aad] must match the aad used at encryption time
 */
export function decrypt(value, encrypted, aad) {
  if (!encrypted) return value;
  const stored = parseStored(value);
  const key = stored && keyring().byId.get(stored.keyId);
  if (!key) {
    decryptFailures += 1;
    return '[unable to decrypt: key missing]';
  }
  try {
    return openWith(key, stored, aad);
  } catch {
    decryptFailures += 1;
    return '[unable to decrypt]';
  }
}

/** Key id of a stored value (null for plain/unknown) - used by the re-encryption script. */
export const storedKeyId = (value, encrypted) => (encrypted ? parseStored(value)?.keyId ?? null : null);

/** Pure keyed hash: HMAC-SHA256(key, value) as hex. */
export const hmacHex = (value, key) => crypto.createHmac('sha256', key).update(String(value)).digest('hex');

let ipKeyCache = null;
let warnedRandomIpKey = false;

/** AUDIT_SALT, else HMAC(active field key, context), else a per-process random key (dev). */
function ipHashKey() {
  if (ipKeyCache) return ipKeyCache;
  const { active, byId } = keyring();
  if (env.auditSalt) ipKeyCache = Buffer.from(env.auditSalt, 'utf8');
  else if (active) ipKeyCache = crypto.createHmac('sha256', byId.get(active.id)).update(IP_HASH_CONTEXT).digest();
  else {
    if (!warnedRandomIpKey) console.warn('[crypto] AUDIT_SALT and field keys unset: IP hashes use a per-process key.');
    warnedRandomIpKey = true;
    ipKeyCache = crypto.randomBytes(32);
  }
  return ipKeyCache;
}

/** Salted, non-reversible IP fingerprint for audit trails (never the raw IP). */
export const ipHash = (ip) => hmacHex(ip || '', ipHashKey());

/** Keyed lookup hash for a secret we must find again but never store (e.g. parent access codes). */
export const lookupHash = (context, value) => hmacHex(`${context}:${value}`, ipHashKey());

/** Unkeyed SHA-256 for non-secret identifiers (cache keys). Never use for IPs/PII. */
export const sha256Hex = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

/** AAD labels: every encrypt/decrypt of a field must use the same label. */
export const AAD = Object.freeze({
  MESSAGE_BODY: 'messages.body',
  CONVERSATION_PREVIEW: 'conversations.lastMessagePreview',
  ALERT_EXCERPT: 'safetyalerts.excerpt',
  ALERT_CONTEXT: 'safetyalerts.context',
  ALERT_NOTE: 'safetyalerts.note',
});
