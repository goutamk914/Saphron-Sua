// Platform console → Reports: contact reports filed by general accounts and safety flags raised
// on general accounts' messages. Safety items carry categories, severity and a summary only;
// the API never returns message text.
import { el, spinner, empty, errorBox, toast, timeago } from '../../ui.js';
import { api, seg } from '../../api.js';
import { personLabel, filterSelect } from './format.js';

const KIND_OPTIONS = [['', 'All reports'], ['contact', 'Contact reports'], ['safety', 'Safety flags']];
const STATUSES = Object.freeze({
  contact: ['open', 'reviewed', 'dismissed', 'actioned'],
  safety: ['open', 'reviewed', 'dismissed', 'escalated'],
});
const STATUS_FILTER = [['', 'Any status'], ['open', 'Open'], ['reviewed', 'Reviewed'], ['dismissed', 'Dismissed'], ['actioned', 'Actioned'], ['escalated', 'Escalated']];
const SEVERITY_CHIP = { high: 'chip--coral', critical: 'chip--coral', medium: 'chip--gold', low: 'chip--mute' };
const cap = (s) => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);

function statusSelect(r, onChanged) {
  const sel = el('select', { class: 'select select--sm', 'aria-label': 'Status' },
    (STATUSES[r.kind] || []).map((s) => el('option', { value: s, text: cap(s), selected: s === r.status })));
  sel.addEventListener('change', async () => {
    const status = sel.value;
    sel.disabled = true;
    try {
      const { report } = await api.patch('/platform/reports/' + seg(r._id), { kind: r.kind, status });
      toast('Marked ' + status);
      onChanged(report || { ...r, status });
    } catch (e) {
      toast(e.message, 'err');
      sel.value = r.status;
    } finally {
      sel.disabled = false;
    }
  });
  return sel;
}

function contactBody(r) {
  return [
    el('b', { text: 'Contact report' }),
    el('small', { text: `${personLabel(r.reporter)} reported ${personLabel(r.subject)} · ${timeago(r.createdAt)}` }),
    r.reason ? el('div', { class: 'platform-report__text', text: 'Reason: ' + r.reason }) : null,
    r.note ? el('div', { class: 'helper', text: 'Note: ' + r.note }) : null,
  ];
}

function safetyBody(r) {
  return [
    el('b', { text: 'Safety flag' }),
    el('small', { text: `${personLabel(r.account)} · ${timeago(r.createdAt)}` }),
    r.summary ? el('div', { class: 'platform-report__text', text: r.summary }) : null,
    el('div', { class: 'platform-report__chips' }, [
      el('span', { class: 'chip ' + (SEVERITY_CHIP[r.severity] || 'chip--mute'), text: cap(r.severity || 'unknown') + ' severity' }),
      ...(r.categories || []).map((c) => el('span', { class: 'chip chip--outline', text: c.label || c.id })),
    ]),
  ];
}

function reportRow(r) {
  const row = el('div', { class: 'row person-row platform-report' });
  const render = (cur) => {
    row.replaceChildren(
      el('div', { class: 'notif__ico', 'aria-hidden': 'true', icon: [cur.kind === 'safety' ? 'shield' : 'flag', 16] }),
      el('div', { class: 'row__main platform-report__main' }, cur.kind === 'safety' ? safetyBody(cur) : contactBody(cur)),
      el('div', { class: 'person-row__actions' }, statusSelect(cur, render)),
    );
  };
  render(r);
  return row;
}

export function reportsPanel(panel) {
  const filters = { kind: '', status: 'open' };
  const results = el('div', {}, spinner('Loading reports'));
  async function load() {
    results.replaceChildren(spinner('Loading reports'));
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => { if (v) params.set(k, v); });
    try {
      const { reports = [] } = await api.get('/platform/reports?' + params.toString());
      results.replaceChildren(reports.length
        ? el('div', { class: 'card card--pad0' }, el('div', { class: 'list list--pad' }, reports.map(reportRow)))
        : empty('Nothing to review', 'Reports and safety flags on general accounts show up here.'));
    } catch (e) { results.replaceChildren(errorBox(e.message)); }
  }
  const set = (key) => (value) => { filters[key] = value; load(); };
  panel.replaceChildren(
    el('div', { class: 'toolbar' }, [
      filterSelect('Report type', KIND_OPTIONS, filters.kind, set('kind')),
      filterSelect('Status', STATUS_FILTER, filters.status, set('status')),
    ]),
    el('p', { class: 'helper platform-note', text: 'Message text is never shown here. Safety flags list only the categories, severity and a summary.' }),
    results,
  );
  load();
}
