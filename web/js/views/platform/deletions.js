// Platform console → Deletion requests from general accounts (org accounts go to their school).
import { el, spinner, empty, errorBox, toast, timeago } from '../../ui.js';
import { api, seg } from '../../api.js';
import { personLabel, filterSelect } from './format.js';

const cap = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : '');
const STATUS_OPTIONS = [['pending', 'Pending'], ['', 'All'], ['approved', 'Approved'], ['denied', 'Denied']];

function requestRow(r, reload) {
  const pending = !r.status || r.status === 'pending';
  const decide = async (action, btn) => {
    if (action === 'approve' && !window.confirm(`Delete the account of ${personLabel(r.user)}? This cannot be undone.`)) return;
    btn.disabled = true;
    try {
      await api.post('/platform/deletion-requests/' + seg(r._id), { action });
      toast(action === 'approve' ? 'Deletion approved' : 'Request denied');
      reload();
    } catch (e) {
      toast(e.message, 'err');
      btn.disabled = false;
    }
  };
  const button = (action, label, cls) => {
    const b = el('button', { class: 'btn btn--sm ' + cls, type: 'button', text: label });
    b.addEventListener('click', () => decide(action, b));
    return b;
  };
  return el('div', { class: 'row person-row' }, [
    el('div', { class: 'row__main' }, [
      el('b', { text: personLabel(r.user) }),
      el('small', { text: [r.user?.role, r.createdAt ? 'requested ' + timeago(r.createdAt) : ''].filter(Boolean).join(' · ') }),
      r.reason ? el('div', { class: 'helper deletion-reason', text: 'Reason: ' + r.reason }) : null,
    ]),
    el('div', { class: 'person-row__actions' }, pending
      ? [button('deny', 'Deny', 'btn--ghost'), button('approve', 'Approve deletion', 'btn--danger')]
      : [el('span', { class: 'chip chip--mute', text: cap(r.status) + (r.decidedBy ? ' by ' + personLabel(r.decidedBy) : '') })]),
  ]);
}

export function deletionsPanel(panel) {
  let status = 'pending';
  const results = el('div', {}, spinner('Loading deletion requests'));
  async function load() {
    results.replaceChildren(spinner('Loading deletion requests'));
    try {
      const { requests = [] } = await api.get('/platform/deletion-requests' + (status ? '?status=' + encodeURIComponent(status) : ''));
      results.replaceChildren(requests.length
        ? el('div', { class: 'card card--pad0' }, el('div', { class: 'list list--pad' }, requests.map((r) => requestRow(r, load))))
        : empty('No deletion requests', 'Requests from general accounts show up here.'));
    } catch (e) { results.replaceChildren(errorBox(e.message)); }
  }
  panel.replaceChildren(
    el('div', { class: 'toolbar' }, filterSelect('Status', STATUS_OPTIONS, status, (v) => { status = v; load(); })),
    results,
  );
  load();
}
