// Shared renderers for settings schema rows (used by Settings, Policies and Family controls).
import { el, icon, switchEl } from '../../ui.js';

export const GROUP_ORDER = ['Notifications', 'Delivery', 'Quiet hours', 'Privacy', 'Appearance'];

const bool = (key, label, group) => ({ key, type: 'boolean', label, group });
/** Used when the server sends no schema (older server); mirrors API_V2 §5. */
export const FALLBACK_SCHEMA = Object.freeze([
  bool('notifications.messages', 'Direct messages', 'Notifications'),
  bool('notifications.groups', 'Group chats', 'Notifications'),
  bool('notifications.announcements', 'Announcements', 'Notifications'),
  bool('notifications.safety', 'Safety alerts', 'Notifications'),
  bool('notifications.tickets', 'Ticket updates', 'Notifications'),
  bool('notifications.events', 'Events & RSVPs', 'Notifications'),
  bool('notifications.surveys', 'Surveys', 'Notifications'),
  bool('notifications.rewards', 'Rewards & badges', 'Notifications'),
  bool('notifications.documents', 'Documents', 'Notifications'),
  bool('delivery.banner', 'Show banners', 'Delivery'),
  bool('delivery.sound', 'Play a sound', 'Delivery'),
  bool('delivery.desktop', 'Desktop notifications', 'Delivery'),
  bool('delivery.email', 'Email me too', 'Delivery'),
  bool('delivery.preview', 'Show message previews', 'Delivery'),
  bool('quietHours.enabled', 'Quiet hours', 'Quiet hours'),
  { key: 'quietHours.start', type: 'time', label: 'Starts', group: 'Quiet hours' },
  { key: 'quietHours.end', type: 'time', label: 'Ends', group: 'Quiet hours' },
  bool('privacy.readReceipts', 'Read receipts', 'Privacy'),
  bool('privacy.typingIndicators', 'Typing indicators', 'Privacy'),
  bool('privacy.showOnline', 'Show when I am online', 'Privacy'),
  { key: 'appearance.theme', type: 'select', label: 'Theme', group: 'Appearance', options: ['system', 'light', 'dark'] },
  bool('appearance.reduceMotion', 'Reduce motion', 'Appearance'),
]);

export const DISABLEABLE = Object.freeze([
  ['messages', 'Messages'], ['announcements', 'Announcements'], ['events', 'Events'], ['rewards', 'Rewards'],
  ['documents', 'Documents'], ['surveys', 'Surveys'], ['tickets', 'Tickets'],
  ['dm.students', 'Student-to-student messages'], ['groups.create', 'Creating group chats'],
]);

const isBool = (def) => def.type === 'boolean' || def.type === 'bool';

const optionPair = (o) => (typeof o === 'object' ? [o.value, o.label || o.value] : [o, String(o).charAt(0).toUpperCase() + String(o).slice(1)]);

/** A control for one setting. onChange(value) fires with the new typed value. */
export function controlFor(def, value, { disabled, onChange }) {
  if (isBool(def)) return switchEl({ checked: Boolean(value), disabled, label: def.label, onchange: (v) => onChange(v) });
  if (def.options) {
    const s = el('select', { class: 'select select--sm', disabled, 'aria-label': def.label }, def.options.map(optionPair).map(([v, t]) => el('option', { value: v, text: t, selected: v === value })));
    s.addEventListener('change', () => onChange(s.value));
    return s;
  }
  const isTime = def.type === 'time';
  const input = el('input', { class: 'input input--sm', type: isTime ? 'time' : 'text', value: value ?? '', disabled, 'aria-label': def.label });
  input.addEventListener('change', () => onChange(input.value));
  return input;
}

export function lockBadge(by) {
  return el('span', { class: 'lock-badge' }, [
    el('span', { 'aria-hidden': 'true', html: icon('lock', 12) }),
    el('span', { text: by === 'parent' ? 'Managed by your parent' : 'Managed by your school' }),
  ]);
}

// The server sends group ids (e.g. "quietHours"); older/fallback schemas use labels.
const GROUP_LABELS = { notifications: 'Notifications', delivery: 'Delivery', quietHours: 'Quiet hours', privacy: 'Privacy', appearance: 'Appearance' };
export const groupLabel = (group) => GROUP_LABELS[group] || group || 'Other';

/** Groups schema rows by group (display label) in the canonical order. */
export function groupSchema(schema) {
  const groups = new Map();
  schema.forEach((def) => { const g = groupLabel(def.group); groups.set(g, [...(groups.get(g) || []), def]); });
  const rank = (g) => (GROUP_ORDER.includes(g) ? GROUP_ORDER.indexOf(g) : GROUP_ORDER.length);
  return [...groups.entries()].sort((a, b) => rank(a[0]) - rank(b[0]));
}

function defaultLockValue(def) {
  if (isBool(def)) return true;
  if (def.options) return optionPair(def.options[0])[0];
  return def.key.endsWith('end') ? '07:00' : '21:00';
}

/**
 * Row with a value control plus a "Lock" switch. locked is { key: value }; onChange(nextLocked).
 */
export function lockRow(def, locked, onChange) {
  const isLocked = def.key in locked;
  const value = isLocked ? locked[def.key] : defaultLockValue(def);
  const valueCtl = controlFor(def, value, { disabled: !isLocked, onChange: (v) => onChange({ ...locked, [def.key]: v }) });
  const lockSw = switchEl({ checked: isLocked, label: 'Lock ' + def.label, onchange: (on) => {
    const next = { ...locked };
    if (on) next[def.key] = defaultLockValue(def);
    else delete next[def.key];
    onChange(next);
  } });
  return el('div', { class: 'setting-row' }, [
    el('span', { text: def.label }),
    el('div', { class: 'setting-row__ctl' }, [valueCtl, el('small', { class: 'helper', 'aria-hidden': 'true', text: 'Lock' }), lockSw]),
  ]);
}

/** Re-renders `container` via fn() and puts keyboard focus back on the control with the same label. */
export function preserveFocus(container, fn) {
  const label = container.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
  fn();
  if (!label) return;
  const match = [...container.querySelectorAll('[aria-label]')].find((n) => n.getAttribute('aria-label') === label);
  if (match) match.focus();
}
