// Platform console → People: every account in every organization plus general accounts.
// Profiles only: the API has no message endpoints, so nothing here can show message text.
import { el, avatar, spinner, empty, errorBox, toast, modal } from '../../ui.js';
import { api, seg } from '../../api.js';
import { askReason } from '../reasonPrompt.js';
import { dateOf, dateTimeOf, tenantLabel, accountStatusChip, filterSelect } from './format.js';

const SEARCH_DEBOUNCE_MS = 250;
const REASON_MIN = 3;
const REASON_MAX = 200;
const ROLE_OPTIONS = [['', 'All roles'], ['member', 'Member'], ['admin', 'Admin'], ['teacher', 'Teacher'], ['parent', 'Parent'], ['student', 'Student']];
const STATUS_OPTIONS = [['', 'Any status'], ['active', 'Active'], ['inactive', 'Inactive'], ['pending', 'Pending approval']];

function detailLine(label, value) {
  return el('div', { class: 'platform-detail__line' }, [el('span', { class: 'helper', text: label }), el('span', { text: value })]);
}

function detailBody(p, onChanged, close) {
  const isInactive = p.isActive === false;
  const toggle = el('button', {
    class: 'btn ' + (isInactive ? 'btn--primary' : 'btn--danger'),
    text: isInactive ? 'Reactivate account' : 'Deactivate account',
    disabled: Boolean(p.deleted),
  });
  toggle.addEventListener('click', () => askReason({
    title: (isInactive ? 'Reactivate ' : 'Deactivate ') + (p.displayName || p.email),
    intro: isInactive ? 'They can sign in again straight away.' : 'They are signed out and cannot sign in until reactivated.',
    confirmLabel: isInactive ? 'Reactivate' : 'Deactivate',
    min: REASON_MIN,
    max: REASON_MAX,
    onSubmit: async (reason) => {
      const { user } = await api.post(`/platform/users/${seg(p._id)}/${isInactive ? 'reactivate' : 'deactivate'}`, { reason });
      toast(isInactive ? 'Account reactivated' : 'Account deactivated');
      close();
      onChanged(user);
    },
  }));
  return [
    el('div', { class: 'platform-detail__head' }, [
      avatar(p.displayName || '?', 56, p.photoURL),
      el('div', {}, [el('b', { text: p.displayName || 'No name' }), el('div', { class: 'helper', text: p.email || '' })]),
    ]),
    el('div', { class: 'platform-detail__chips' }, [
      el('span', { class: 'chip chip--outline', text: p.role }),
      accountStatusChip(p),
      p.platformRole === 'owner' ? el('span', { class: 'chip chip--grape', text: 'Platform owner' }) : null,
    ]),
    el('div', { class: 'platform-detail__lines' }, [
      detailLine('Organization', tenantLabel(p)),
      detailLine('Age confirmed', p.role === 'member' ? (p.ageConfirmed ? 'Yes' : 'Not yet') : 'Not needed (school account)'),
      detailLine('Last sign-in', dateTimeOf(p.lastLoginAt)),
      detailLine('Created', dateOf(p.createdAt)),
    ]),
    el('p', { class: 'helper', text: 'Deactivating or reactivating is recorded in the audit log with your reason.' }),
    el('div', { class: 'row-actions row-actions--start' }, toggle),
  ];
}

/** Opens the detail drawer for one account; reads the latest profile first. */
async function openDetail(id, onChanged) {
  const body = el('div', { class: 'platform-detail' }, spinner('Loading account'));
  const m = modal({ title: 'Account', body, size: 'drawer' });
  try {
    const { user } = await api.get('/platform/users/' + seg(id));
    body.replaceChildren(...detailBody(user, onChanged, m.close));
  } catch (e) {
    body.replaceChildren(errorBox(e.message));
  }
}

function personRow(p, onOpen) {
  return el('button', { class: 'row person-row platform-person', type: 'button', onclick: () => onOpen(p._id) }, [
    avatar(p.displayName || '?', 40, p.photoURL),
    el('div', { class: 'row__main' }, [el('b', { text: p.displayName || p.email || 'No name' }), el('small', { text: p.email || '' })]),
    el('div', { class: 'person-row__actions' }, [
      el('span', { class: 'chip chip--outline', text: p.role }),
      el('span', { class: 'chip chip--mute', text: tenantLabel(p) }),
      accountStatusChip(p),
    ]),
  ]);
}

/** Renders the People panel into `panel`. `orgs` = [{ _id, name }] for the org filter. */
export function peoplePanel(panel, { orgs = [], initialOrg = '' } = {}) {
  const filters = { q: '', org: initialOrg, role: '', status: '' };
  const list = el('div', { class: 'list list--pad' });
  const listCard = el('div', { class: 'card card--pad0' }, list);
  const more = el('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: 'Load more', hidden: true });
  const results = el('div', {}, spinner('Loading people'));
  let cursor = null;
  let seq = 0;

  const replaceRow = (user) => {
    const old = list.querySelector(`[data-id="${CSS.escape(user._id)}"]`);
    if (old) old.replaceWith(rowFor(user));
  };
  const rowFor = (p) => { const r = personRow(p, (id) => openDetail(id, replaceRow)); r.dataset.id = p._id; return r; };

  async function load({ append = false } = {}) {
    const mySeq = ++seq;
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => { if (v) params.set(k, v); });
    if (append && cursor) params.set('cursor', cursor);
    if (!append) results.replaceChildren(spinner('Loading people'));
    more.disabled = true;
    try {
      const { users = [], nextCursor = null } = await api.get('/platform/users?' + params.toString());
      if (mySeq !== seq) return;
      cursor = nextCursor;
      if (!append) list.replaceChildren();
      list.append(...users.map(rowFor));
      more.hidden = !cursor;
      results.replaceChildren(list.childElementCount ? listCard : empty('No people found', 'Try a different search or filter.'), el('div', { class: 'platform-more' }, more));
    } catch (e) {
      if (mySeq === seq) results.replaceChildren(errorBox(e.message));
    } finally {
      more.disabled = false;
    }
  }
  more.addEventListener('click', () => load({ append: true }));

  let timer = null;
  const search = el('input', { class: 'input', type: 'search', placeholder: 'Search name or email…', 'aria-label': 'Search people' });
  search.addEventListener('input', () => { filters.q = search.value.trim(); clearTimeout(timer); timer = setTimeout(load, SEARCH_DEBOUNCE_MS); });
  const set = (key) => (value) => { filters[key] = value; load(); };
  const orgOptions = [['', 'All organizations'], ['general', 'General accounts'], ...orgs.map((o) => [o._id, o.name])];

  panel.replaceChildren(
    el('div', { class: 'toolbar' }, [
      el('div', { class: 'toolbar__grow' }, search),
      filterSelect('Organization', orgOptions, filters.org, set('org')),
      filterSelect('Role', ROLE_OPTIONS, '', set('role')),
      filterSelect('Status', STATUS_OPTIONS, '', set('status')),
    ]),
    results,
  );
  load();
}
