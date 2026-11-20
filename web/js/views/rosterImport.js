// Roster CSV input (paste or upload) with a validated preview table.
// Used by the setup wizard (People step) and People → Import roster.
import { el, icon, modal, toast, field } from '../ui.js';
import { api } from '../api.js';
import { parseRoster, toApiPerson, SAMPLE_CSV, ROSTER_COLUMNS } from '../roster.js';

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const PREVIEW_LIMIT = 200;

function statusCell(r) {
  if (r.errors.length) return el('td', { class: 'roster__status is-error' }, [el('span', { 'aria-hidden': 'true', html: icon('x', 14) }), el('span', { text: r.errors.join('; ') })]);
  if (r.warnings.length) return el('td', { class: 'roster__status is-warn' }, [el('span', { 'aria-hidden': 'true', html: icon('alert', 14) }), el('span', { text: r.warnings.join('; ') })]);
  return el('td', { class: 'roster__status is-ok' }, [el('span', { 'aria-hidden': 'true', html: icon('check', 14) }), el('span', { text: 'Ready' })]);
}

function previewTable(rows) {
  const shown = rows.slice(0, PREVIEW_LIMIT);
  return el('div', { class: 'table-wrap' }, [
    el('table', { class: 'roster' }, [
      el('thead', {}, el('tr', {}, ['Row', 'Email', 'Name', 'Role', 'Grade', 'Classroom', 'Guardians', 'Status'].map((h) => el('th', { scope: 'col', text: h })))),
      el('tbody', {}, shown.map((r) => el('tr', { class: r.errors.length ? 'has-error' : '' }, [
        el('td', { text: String(r.line) }), el('td', { text: r.person.email }), el('td', { text: r.person.name }), el('td', { text: r.person.role }),
        el('td', { text: r.person.grade }), el('td', { text: r.person.classroom }), el('td', { text: r.person.guardianEmails.join('; ') }), statusCell(r),
      ]))),
    ]),
    rows.length > PREVIEW_LIMIT ? el('p', { class: 'helper', text: `Showing the first ${PREVIEW_LIMIT} of ${rows.length} rows.` }) : null,
  ]);
}

function summaryLine(rows) {
  const errors = rows.filter((r) => r.errors.length).length;
  const warns = rows.filter((r) => !r.errors.length && r.warnings.length).length;
  return el('p', { class: 'roster__summary', role: 'status' }, [
    el('b', { text: `${rows.length - errors} ready` }),
    errors ? el('span', { class: 'is-error', text: ` · ${errors} with errors (skipped)` }) : null,
    warns ? el('span', { class: 'is-warn', text: ` · ${warns} with warnings` }) : null,
  ]);
}

/**
 * @param {{ emailDomain?: string, classroomNames?: string[], initialText?: string, onChange?: Function }} opts
 * @returns {{ el: HTMLElement, people: () => object[], text: () => string, parsed: () => object }}
 */
export function rosterInput({ emailDomain, classroomNames, initialText = '', onChange }) {
  let parsed = { rows: [], people: [], error: null };
  const preview = el('div', { class: 'roster__preview', 'aria-live': 'polite' });
  const text = el('textarea', { class: 'textarea textarea--mono', rows: '7', spellcheck: 'false', placeholder: ROSTER_COLUMNS.join(','), 'aria-label': 'Roster CSV' });
  text.value = initialText;
  const file = el('input', { type: 'file', accept: '.csv,text/csv', class: 'sr-only', id: 'roster-file-' + Date.now() });

  function reparse() {
    parsed = text.value.trim() ? parseRoster(text.value, { emailDomain, classroomNames }) : { rows: [], people: [], error: null };
    if (parsed.error) preview.replaceChildren(el('div', { class: 'error-box', role: 'alert', text: parsed.error }));
    else preview.replaceChildren(...(parsed.rows.length ? [summaryLine(parsed.rows), previewTable(parsed.rows)] : []));
    if (onChange) onChange(parsed);
  }
  let timer = null;
  text.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(reparse, 300); });
  file.addEventListener('change', () => {
    const f = file.files?.[0];
    if (!f) return;
    if (f.size > MAX_FILE_BYTES) { toast('That file is too large (2 MB max).', 'err'); return; }
    f.text().then((t) => { text.value = t; reparse(); }).catch(() => toast('Could not read that file.', 'err'));
  });

  const node = el('div', { class: 'roster-input' }, [
    el('p', { class: 'helper' }, ['Columns: ', el('code', { text: ROSTER_COLUMNS.join(',') }), '. Separate multiple guardian emails with ";". Quoted fields are fine.']),
    el('div', { class: 'row-actions row-actions--start' }, [
      el('label', { class: 'btn btn--ghost btn--sm', for: file.id }, [el('span', { 'aria-hidden': 'true', html: icon('upload', 15) }), 'Upload CSV']),
      file,
      el('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: 'Use a sample', onclick: () => { text.value = SAMPLE_CSV; reparse(); } }),
    ]),
    field('Or paste CSV', text),
    preview,
  ]);
  if (initialText) reparse();
  return { el: node, people: () => parsed.people.map(toApiPerson), text: () => text.value, parsed: () => parsed };
}

/** Renders the server's import result (summary + row errors). */
export function importResult({ summary = {}, errors = [] }) {
  const items = Object.entries(summary).filter(([, v]) => typeof v === 'number');
  return el('div', { class: 'import-result' }, [
    el('div', { class: 'grid grid--stats' }, items.map(([k, v]) => el('div', { class: 'card stat-mini' }, [el('b', { text: String(v) }), el('span', { text: k })]))),
    errors.length ? el('div', { class: 'error-box', role: 'alert' }, [
      el('b', { text: `${errors.length} row${errors.length === 1 ? '' : 's'} could not be imported:` }),
      el('ul', {}, errors.map((e) => el('li', { text: `Row ${e.row}: ${e.message}` }))),
    ]) : null,
  ]);
}

/** People page modal: POST /api/admin/roster/import. */
export function openRosterImport({ emailDomain, classroomNames, onDone }) {
  const input = rosterInput({ emailDomain, classroomNames });
  const resultSlot = el('div');
  const submit = el('button', { class: 'btn btn--primary', text: 'Import' });
  const m = modal({ title: 'Import roster', size: 'lg', body: [input.el, resultSlot], footer: [el('button', { class: 'btn btn--ghost', text: 'Close', onclick: () => m.close() }), submit] });
  submit.addEventListener('click', async () => {
    const people = input.people();
    if (!people.length) { toast('No valid rows to import', 'err'); return; }
    submit.disabled = true;
    try {
      const res = await api.post('/admin/roster/import', { people });
      resultSlot.replaceChildren(importResult(res));
      toast('Roster imported');
      if (onDone) onDone();
    } catch (e) { toast(e.message, 'err'); }
    finally { submit.disabled = false; }
  });
}
