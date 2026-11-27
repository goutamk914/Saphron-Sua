// Platform console → Organizations: one card per organization plus the general-accounts bucket.
import { el, empty } from '../../ui.js';
import { dateOf } from './format.js';

const ROLE_ORDER = ['admin', 'teacher', 'parent', 'student', 'member'];
const cap = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : '');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function roleChips(byRole = {}) {
  const roles = Object.keys(byRole).sort((a, b) => ROLE_ORDER.indexOf(a) - ROLE_ORDER.indexOf(b));
  return el('div', { class: 'platform-org__roles' }, roles.map((r) => el('span', { class: 'chip chip--mute', text: plural(byRole[r] || 0, r) })));
}

function orgCard({ title, sub, counts = {}, chip, onPeople }) {
  return el('div', { class: 'card platform-org' }, [
    el('div', { class: 'platform-org__head' }, [
      el('div', { class: 'action__ico', 'aria-hidden': 'true', icon: ['building', 20] }),
      el('div', { class: 'platform-org__title' }, [el('b', { text: title }), sub ? el('small', { class: 'helper', text: sub }) : null]),
      chip,
    ]),
    el('div', { class: 'platform-org__counts' }, [
      el('div', { class: 'stat-mini' }, [el('b', { text: String(counts.total || 0) }), el('span', { text: 'Accounts' })]),
      el('div', { class: 'stat-mini' }, [el('b', { text: String(counts.active || 0) }), el('span', { text: 'Active' })]),
    ]),
    roleChips(counts.byRole),
    el('div', { class: 'row-actions row-actions--start' }, el('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: 'View people', onclick: onPeople })),
  ]);
}

/**
 * @param {HTMLElement} panel
 * @param {{ orgs: Array, general: object }} data from GET /platform/orgs
 * @param {(org: string) => void} showPeople opens People filtered by an org id or "general"
 */
export function orgsPanel(panel, data, showPeople) {
  const orgs = data?.orgs || [];
  const cards = orgs.map((o) => orgCard({
    title: o.name,
    sub: [cap(o.type), 'created ' + dateOf(o.createdAt)].filter(Boolean).join(' · '),
    counts: o.counts,
    chip: o.onboardingComplete === false ? el('span', { class: 'chip chip--gold', text: 'Setup not finished' }) : null,
    onPeople: () => showPeople(o._id),
  }));
  cards.push(orgCard({
    title: 'General accounts',
    sub: 'Not part of any organization',
    counts: data?.general,
    chip: null,
    onPeople: () => showPeople('general'),
  }));
  panel.replaceChildren(cards.length ? el('div', { class: 'grid grid--2 platform-orgs' }, cards) : empty('No organizations yet'));
}
