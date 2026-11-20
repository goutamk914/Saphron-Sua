// People page modals: add user, new classroom, link guardians.
import { el, icon, avatar, modal, toast, field, errorBox } from '../ui.js';
import { api } from '../api.js';

const SEARCH_DEBOUNCE_MS = 250;
const GRADES = ['Pre-K', 'K', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'];

export function openAddUser({ onDone }) {
  const f = {
    name: el('input', { class: 'input', autocomplete: 'off' }),
    email: el('input', { class: 'input', type: 'email', placeholder: 'name@school.org' }),
    role: el('select', { class: 'select' }, ['parent', 'teacher', 'student', 'admin'].map((r) => el('option', { value: r, text: r }))),
    grade: el('input', { class: 'input', placeholder: 'K–12' }),
  };
  const submit = el('button', { class: 'btn btn--primary', text: 'Create' });
  const m = modal({
    title: 'Add a person',
    body: [field('Full name', f.name), field('Email', f.email), el('div', { class: 'form-2col' }, [field('Role', f.role), field('Grade (students)', f.grade)]), el('p', { class: 'helper', text: 'They sign in with this email via Google or Microsoft.' })],
    footer: [el('button', { class: 'btn btn--ghost', text: 'Cancel', onclick: () => m.close() }), submit],
  });
  submit.addEventListener('click', async () => {
    if (!f.name.value.trim() || !f.email.value.trim()) { toast('Name and email are required', 'err'); return; }
    submit.disabled = true;
    try {
      await api.post('/admin/users', { displayName: f.name.value.trim(), email: f.email.value.trim().toLowerCase(), role: f.role.value, gradeLevel: f.grade.value.trim() });
      m.close(); toast('Person added'); onDone();
    } catch (e) { toast(e.message, 'err'); submit.disabled = false; }
  });
}

export function openNewClassroom({ teachers, onDone }) {
  const name = el('input', { class: 'input', placeholder: 'Room 3B' });
  const grade = el('select', { class: 'select' }, GRADES.map((g) => el('option', { value: g, text: g })));
  const teacher = el('select', { class: 'select' }, [el('option', { value: '', text: 'Choose a teacher…' }), ...teachers.map((t) => el('option', { value: t._id, text: `${t.displayName} (${t.email})` }))]);
  const submit = el('button', { class: 'btn btn--primary', text: 'Create classroom' });
  const m = modal({
    title: 'New classroom',
    body: [field('Name', name), el('div', { class: 'form-2col' }, [field('Grade', grade), field('Teacher', teacher)]), el('p', { class: 'helper', text: 'Students placed in this classroom automatically get a chat with the teacher.' })],
    footer: [el('button', { class: 'btn btn--ghost', text: 'Cancel', onclick: () => m.close() }), submit],
  });
  submit.addEventListener('click', async () => {
    if (!name.value.trim() || !teacher.value) { toast('Name and teacher are required', 'err'); return; }
    submit.disabled = true;
    try {
      await api.post('/admin/classrooms', { name: name.value.trim(), gradeLevel: grade.value, teacherId: teacher.value, studentIds: [] });
      m.close(); toast('Classroom created'); onDone();
    } catch (e) { toast(e.message, 'err'); submit.disabled = false; }
  });
}

/** Link parents/guardians to a student (POST /api/admin/users/:id/guardians). */
export function openGuardians({ student, onDone }) {
  let selected = new Map((student.guardians || []).filter((g) => typeof g === 'object').map((g) => [g._id, g]));
  const ids = new Set((student.guardians || []).map((g) => (typeof g === 'object' ? g._id : g)));
  const chips = el('div', { class: 'chips' });
  const results = el('div', { class: 'picker__results' });
  const search = el('input', { class: 'input', type: 'search', placeholder: 'Search parents by name or email', 'aria-label': 'Search parents' });

  function renderChips() {
    chips.replaceChildren(...[...selected.values()].map((g) => el('span', { class: 'chip chip--gold chip--removable' }, [
      el('span', { text: g.displayName }),
      el('button', { class: 'chip__x', 'aria-label': 'Remove ' + g.displayName, html: icon('x', 12), onclick: () => { selected.delete(g._id); ids.delete(g._id); renderChips(); } }),
    ])));
  }
  let timer = null;
  async function load() {
    try {
      const { users = [] } = await api.get('/admin/users?role=parent&q=' + encodeURIComponent(search.value.trim()));
      results.replaceChildren(...(users.length ? users.map((u) => el('button', { type: 'button', class: 'picker__row', 'aria-pressed': String(ids.has(u._id)), onclick: () => { selected.set(u._id, u); ids.add(u._id); renderChips(); } }, [
        avatar(u.displayName, 32), el('span', { class: 'picker__who' }, [el('b', { text: u.displayName }), el('small', { class: 'helper', text: u.email })]),
      ])) : [el('div', { class: 'helper picker__none', text: 'No parents found. Add them first or import a roster.' })]));
    } catch (e) { results.replaceChildren(errorBox(e.message)); }
  }
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, SEARCH_DEBOUNCE_MS); });
  renderChips(); load();

  const submit = el('button', { class: 'btn btn--primary', text: 'Save guardians' });
  const m = modal({
    title: 'Guardians for ' + student.displayName,
    body: [el('p', { class: 'helper', text: 'Guardians can message this student, read their chats in Family, and get safety alerts.' }), chips, search, results],
    footer: [el('button', { class: 'btn btn--ghost', text: 'Cancel', onclick: () => m.close() }), submit],
  });
  submit.addEventListener('click', async () => {
    submit.disabled = true;
    try { await api.post(`/admin/users/${student._id}/guardians`, { guardianIds: [...ids] }); m.close(); toast('Guardians updated'); onDone(); }
    catch (e) { toast(e.message, 'err'); submit.disabled = false; }
  });
}
