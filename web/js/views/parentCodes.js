// Staff: issue printable one-time parent access codes. A parent who signs up and enters
// their child's code is approved automatically and linked to that child.
import { el, spinner, empty, errorBox, toast, pageHead } from '../ui.js';
import { api } from '../api.js';

const dateOf = (d) => new Date(d).toLocaleDateString(undefined, { dateStyle: 'medium' });

function studentRow(s, picked) {
  const box = el('input', { type: 'checkbox', 'aria-label': 'Select ' + s.displayName, onchange: () => (box.checked ? picked.add(s._id) : picked.delete(s._id)) });
  return el('label', { class: 'pc-row' }, [
    box,
    el('span', { class: 'pc-row__name', text: s.displayName }),
    el('span', { class: 'helper', text: [s.classroom?.name, s.gradeLevel ? 'Grade ' + s.gradeLevel : ''].filter(Boolean).join(' · ') }),
    el('span', { class: 'chip chip--mute', text: `${s.guardianCount} guardian${s.guardianCount === 1 ? '' : 's'}` }),
    s.activeCodeExpiresAt ? el('span', { class: 'chip chip--gold', text: 'Code out until ' + dateOf(s.activeCodeExpiresAt) }) : null,
  ]);
}

function codeSlips(codes) {
  return el('div', { class: 'pc-slips' }, codes.map((c) => el('div', { class: 'card pc-slip' }, [
    el('b', { text: c.displayName }),
    c.classroom ? el('div', { class: 'helper', text: c.classroom }) : null,
    el('div', { class: 'pc-slip__code', text: c.code }),
    el('p', { class: 'helper', text: `Sign up at Saphron Sua, then enter this code to connect to ${c.displayName}. Works once; expires ${dateOf(c.expiresAt)}.` }),
  ])));
}

function resultPanel(codes, back) {
  return el('div', {}, [
    el('div', { class: 'error-box pc-warning', role: 'note', text: 'These codes are shown only once. Print or copy them now. If one is lost, create a new code and the old one stops working.' }),
    el('div', { class: 'pc-actions' }, [
      el('button', { class: 'btn btn--primary btn--sm', icon: ['download', 16], text: ' Print slips', onclick: () => window.print() }),
      el('button', { class: 'btn btn--ghost btn--sm', text: 'Done', onclick: back }),
    ]),
    codeSlips(codes),
  ]);
}

export default function parentCodesView() {
  const body = el('div', {}, spinner('Loading students'));
  const root = el('div', { class: 'parent-codes' }, [
    pageHead('Parent codes', 'Families who enter their child’s code are approved and connected automatically'),
    body,
  ]);

  async function load() {
    body.replaceChildren(spinner('Loading students'));
    try {
      const { students = [] } = await api.get('/parent-codes/students');
      if (!students.length) { body.replaceChildren(empty('No students yet', 'Students in your classes will show up here.')); return; }
      const picked = new Set();
      const create = async () => {
        if (!picked.size) { toast('Pick at least one student.'); return; }
        try {
          const { codes } = await api.post('/parent-codes', { studentIds: [...picked] });
          body.replaceChildren(resultPanel(codes, load));
        } catch (e) { toast(e.message, 'error'); }
      };
      const selectAll = () => body.querySelectorAll('.pc-row input').forEach((b) => { if (!b.checked) b.click(); });
      body.replaceChildren(
        el('div', { class: 'pc-actions' }, [
          el('button', { class: 'btn btn--ghost btn--sm', text: 'Select all', onclick: selectAll }),
          el('button', { class: 'btn btn--primary btn--sm', icon: ['plus', 16], text: ' Create codes', onclick: create }),
        ]),
        el('div', { class: 'card pc-list' }, students.map((s) => studentRow(s, picked))),
      );
    } catch (e) { body.replaceChildren(errorBox(e.message)); }
  }

  load();
  return root;
}
