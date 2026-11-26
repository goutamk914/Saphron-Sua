// Settings schema, defaults and the precedence engine (pure; no DB access).
// Precedence: school lock > parent lock > user value > default.
// Disabled features/pages are the union of school + parent lists.

export const POLICY_ROLES = Object.freeze(['student', 'parent', 'teacher']);

export const FEATURES = Object.freeze([
  'messages', 'announcements', 'events', 'rewards', 'documents', 'surveys', 'tickets',
  'dm.students', 'groups.create',
]);

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const THEMES = ['system', 'light', 'dark'];

const bool = (key, label, group, def = true) => ({ key, type: 'bool', label, group, default: def });

export const SETTINGS_SCHEMA = Object.freeze([
  bool('notifications.messages', 'Direct messages', 'notifications'),
  bool('notifications.groups', 'Group chats', 'notifications'),
  bool('notifications.announcements', 'Announcements', 'notifications'),
  bool('notifications.safety', 'Safety alerts', 'notifications'),
  bool('notifications.tickets', 'Help-desk tickets', 'notifications'),
  bool('notifications.events', 'Events', 'notifications'),
  bool('notifications.surveys', 'Surveys', 'notifications'),
  bool('notifications.rewards', 'Rewards', 'notifications'),
  bool('notifications.documents', 'Documents', 'notifications'),
  bool('delivery.banner', 'Show banners', 'delivery'),
  bool('delivery.sound', 'Play sounds', 'delivery'),
  bool('delivery.desktop', 'Desktop / push notifications', 'delivery'),
  bool('delivery.email', 'Email me notifications', 'delivery', false),
  bool('delivery.preview', 'Show message previews', 'delivery'),
  bool('quietHours.enabled', 'Quiet hours', 'quietHours', false),
  { key: 'quietHours.start', type: 'time', label: 'Quiet hours start', group: 'quietHours', default: '21:00' },
  { key: 'quietHours.end', type: 'time', label: 'Quiet hours end', group: 'quietHours', default: '07:00' },
  bool('privacy.readReceipts', 'Send read receipts', 'privacy'),
  bool('privacy.typingIndicators', 'Show when I am typing', 'privacy'),
  bool('privacy.showOnline', 'Show when I am online', 'privacy'),
  { key: 'appearance.theme', type: 'enum', label: 'Theme', group: 'appearance', default: 'system', options: THEMES },
  bool('appearance.reduceMotion', 'Reduce motion', 'appearance', false),
]);

const SCHEMA_BY_KEY = new Map(SETTINGS_SCHEMA.map((s) => [s.key, s]));

export const DEFAULT_SETTINGS = Object.freeze(
  Object.fromEntries(SETTINGS_SCHEMA.map((s) => [s.key, s.default]))
);

// Role-specific defaults: students' lock screens never show message previews unless changed.
export const ROLE_DEFAULTS = Object.freeze({ student: Object.freeze({ 'delivery.preview': false }) });

export class SettingsError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const isSettingKey = (key) => SCHEMA_BY_KEY.has(key);

export function isValidValue(key, value) {
  const def = SCHEMA_BY_KEY.get(key);
  if (!def) return false;
  if (def.type === 'bool') return typeof value === 'boolean';
  if (def.type === 'time') return typeof value === 'string' && TIME_RE.test(value);
  if (def.type === 'enum') return def.options.includes(value);
  return false;
}

/** Public schema (for GET /api/settings). */
export const publicSchema = () => SETTINGS_SCHEMA.map(({ key, type, label, group, options }) => (
  options ? { key, type, label, group, options: [...options] } : { key, type, label, group }
));

const validEntries = (obj) => Object.entries(obj && typeof obj === 'object' ? obj : {})
  .filter(([k, v]) => isValidValue(k, v));

const toPlain = (v) => (v && typeof v.toObject === 'function' ? v.toObject() : v);

export function policyFor(school, role) {
  const policies = toPlain(school?.policies) || {};
  const p = toPlain(policies[role]) || {};
  return { locked: toPlain(p.locked) || {}, disabled: Array.isArray(p.disabled) ? [...p.disabled] : [] };
}

export function parentControlsFor(user) {
  if (user?.role !== 'student') return { locked: {}, disabled: [] };
  const c = toPlain(user.parentControls) || {};
  return { locked: toPlain(c.locked) || {}, disabled: Array.isArray(c.disabled) ? [...c.disabled] : [] };
}

/**
 * Compute what a user actually gets.
 * @returns {{ values: object, locks: object, disabled: string[] }}
 */
export function effectiveSettings(user, school) {
  const schoolPolicy = policyFor(school, user?.role);
  const parent = parentControlsFor(user);

  const parentLocks = Object.fromEntries(validEntries(parent.locked).map(([k, v]) => [k, { by: 'parent', value: v }]));
  const schoolLocks = Object.fromEntries(validEntries(schoolPolicy.locked).map(([k, v]) => [k, { by: 'school', value: v }]));
  const locks = { ...parentLocks, ...schoolLocks };

  const values = {
    ...DEFAULT_SETTINGS,
    ...(ROLE_DEFAULTS[user?.role] || {}),
    ...Object.fromEntries(validEntries(toPlain(user?.settings))),
    ...Object.fromEntries(Object.entries(locks).map(([k, l]) => [k, l.value])),
  };

  const disabled = [...new Set([...schoolPolicy.disabled, ...parent.disabled])]
    .filter((f) => FEATURES.includes(f));

  return { values, locks, disabled };
}

export const isDisabled = (effective, feature) => effective.disabled.includes(feature);

/**
 * Validate a PATCH body and return the user's NEW stored settings object.
 * Throws SettingsError(400) for unknown keys / bad values, (403) for locked keys.
 */
export function applySettingsPatch(user, school, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new SettingsError(400, 'Body must be an object of { key: value }.');
  }
  const { locks } = effectiveSettings(user, school);
  const entries = Object.entries(patch);
  for (const [key, value] of entries) {
    if (!isSettingKey(key)) throw new SettingsError(400, `Unknown setting: ${key}`);
    if (locks[key]) throw new SettingsError(403, `"${key}" is locked by your ${locks[key].by === 'school' ? 'school' : 'parent/guardian'}.`);
    if (!isValidValue(key, value)) throw new SettingsError(400, `Invalid value for ${key}.`);
  }
  return { ...(toPlain(user?.settings) || {}), ...Object.fromEntries(entries) };
}

/** Validate a { locked, disabled } controls/policy object; returns a clean copy. */
export function sanitizeControls(input, label = 'controls') {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SettingsError(400, `${label} must be an object.`);
  }
  const locked = input.locked ?? {};
  const disabled = input.disabled ?? [];
  if (typeof locked !== 'object' || Array.isArray(locked)) throw new SettingsError(400, `${label}.locked must be an object.`);
  if (!Array.isArray(disabled)) throw new SettingsError(400, `${label}.disabled must be an array.`);
  for (const [k, v] of Object.entries(locked)) {
    if (!isSettingKey(k)) throw new SettingsError(400, `Unknown setting: ${k}`);
    if (!isValidValue(k, v)) throw new SettingsError(400, `Invalid value for ${k}.`);
  }
  const badFeature = disabled.find((f) => !FEATURES.includes(f));
  if (badFeature !== undefined) throw new SettingsError(400, `Unknown feature: ${badFeature}`);
  return { locked: { ...locked }, disabled: [...new Set(disabled)] };
}

/** Validate the admin policies body: { student?, parent?, teacher? }. */
export function sanitizePolicies(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SettingsError(400, 'policies must be an object.');
  }
  const unknown = Object.keys(input).find((r) => !POLICY_ROLES.includes(r));
  if (unknown) throw new SettingsError(400, `Unknown policy role: ${unknown}`);
  return Object.fromEntries(POLICY_ROLES.map((role) => [
    role,
    input[role] === undefined ? { locked: {}, disabled: [] } : sanitizeControls(input[role], `policies.${role}`),
  ]));
}

// ---- v1 notification prefs bridge ----
const V1_KEYS = ['messages', 'tickets', 'events', 'announcements', 'surveys', 'rewards'];

export function toV1Prefs(values) {
  const prefs = Object.fromEntries(V1_KEYS.map((k) => [k, values[`notifications.${k}`]]));
  return { ...prefs, channel: values['delivery.email'] ? 'both' : 'in_app' };
}

export function fromV1Prefs(body) {
  const src = body && typeof body === 'object' ? body : {};
  const toggles = V1_KEYS.filter((k) => src[k] !== undefined).map((k) => [`notifications.${k}`, src[k]]);
  const channel = ['in_app', 'email', 'both'].includes(src.channel)
    ? [['delivery.email', src.channel !== 'in_app']]
    : [];
  return Object.fromEntries([...toggles, ...channel]);
}
