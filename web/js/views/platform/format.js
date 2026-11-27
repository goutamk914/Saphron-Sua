// Small display helpers shared by the platform console panels.
import { el } from '../../ui.js';

export const dateOf = (d) => (d ? new Date(d).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—');
export const dateTimeOf = (d) => (d ? new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');

/** "Sandbox Elementary" / "General" / "No organization" for a platform profile. */
export function tenantLabel(p) {
  if (p?.org?.name) return p.org.name;
  return p?.tenant === 'general' ? 'General' : 'No organization';
}

/** One status chip for a platform profile. */
export function accountStatusChip(p) {
  if (p?.deleted) return el('span', { class: 'chip chip--mute', text: 'Deleted' });
  if (p?.pendingApproval) return el('span', { class: 'chip chip--gold', text: 'Pending approval' });
  if (p?.isActive === false) return el('span', { class: 'chip chip--coral', text: 'Inactive' });
  return el('span', { class: 'chip chip--green', text: 'Active' });
}

/** "Ava Student (ava@school.org)" for a { displayName, email } person, or a dash. */
export function personLabel(p) {
  if (!p) return '—';
  const name = p.displayName || p.email || 'Unknown account';
  return p.email && p.email !== name ? `${name} (${p.email})` : name;
}

/** A labelled select; options are [value, label] pairs. */
export function filterSelect(label, options, value, onChange) {
  const sel = el('select', { class: 'select select--sm', 'aria-label': label },
    options.map(([v, t]) => el('option', { value: v, text: t, selected: v === value })));
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}
