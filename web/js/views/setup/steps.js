// Setup wizard steps: Organization, Policies, Classrooms, Channels.
import { el, icon, switchEl } from '../../ui.js';
import { orgForm } from '../settings/orgForm.js';

const GRADES = ['Pre-K', 'K', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'];
const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function orgStep(state, update) {
  const form = orgForm(state.org);
  return {
    el: el('div', {}, [el('p', { class: 'helper', text: 'Tell us about your school, district or county office.' }), form.el]),
    validate: () => form.validate(),
    commit: () => update({ org: form.values() }),
  };
}

function policySwitch(label, hint, checked, onchange) {
  return el('div', { class: 'setting-row' }, [
    el('div', {}, [el('b', { text: label }), el('small', { class: 'helper', text: hint })]),
    switchEl({ checked, label, onchange }),
  ]);
}

export function policiesStep(state, update) {
  let p = state.policies;
  return {
    el: el('div', { class: 'settings-stack' }, [
      el('p', { class: 'helper', text: 'You can fine-tune every setting later under Settings → Policies.' }),
      el('section', { class: 'card settings-card' }, [
        policySwitch('Students can message other students', 'Teachers and parents are always reachable. Unsafe messages alert teachers either way.', p.studentDms, (v) => { p = { ...p, studentDms: v }; }),
        policySwitch('Students can create group chats', 'Groups can include classmates, teachers and their own parents.', p.studentGroups, (v) => { p = { ...p, studentGroups: v }; }),
      ]),
    ]),
    validate: () => null,
    commit: () => update({ policies: p }),
  };
}

function classroomRow(c, onChange, onRemove) {
  const name = el('input', { class: 'input', value: c.name, placeholder: 'Room 3B', 'aria-label': 'Classroom name' });
  const grade = el('select', { class: 'select', 'aria-label': 'Grade' }, GRADES.map((g) => el('option', { value: g, text: g === 'Pre-K' || g === 'K' ? g : 'Grade ' + g, selected: g === c.gradeLevel })));
  const teacher = el('input', { class: 'input', type: 'email', value: c.teacherEmail, placeholder: 'teacher@school.org', 'aria-label': 'Teacher email' });
  const sync = () => onChange({ name: name.value.trim(), gradeLevel: grade.value, teacherEmail: teacher.value.trim().toLowerCase() });
  [name, grade, teacher].forEach((n) => { n.addEventListener('input', sync); n.addEventListener('change', sync); });
  return el('div', { class: 'classroom-row' }, [name, grade, teacher, el('button', { class: 'iconbtn', 'aria-label': 'Remove classroom', html: icon('trash', 16), onclick: onRemove })]);
}

export function classroomsStep(state, update) {
  let rooms = state.classrooms.length ? state.classrooms : [{ name: '', gradeLevel: 'K', teacherEmail: '' }];
  const list = el('div', { class: 'classroom-rows' });
  function render() {
    list.replaceChildren(
      el('div', { class: 'classroom-row classroom-row--head', 'aria-hidden': 'true' }, [el('span', { text: 'Name' }), el('span', { text: 'Grade' }), el('span', { text: 'Teacher email' }), el('span')]),
      ...rooms.map((c, i) => classroomRow(c, (next) => { rooms = rooms.map((r, j) => (j === i ? next : r)); }, () => { rooms = rooms.filter((_, j) => j !== i); render(); })),
    );
  }
  render();
  const filled = () => rooms.filter((r) => r.name || r.teacherEmail);
  return {
    el: el('div', {}, [
      el('p', { class: 'helper', text: 'Each student automatically gets a chat with their classroom teacher. Teachers can be in your roster (next step) or already have accounts.' }),
      list,
      el('button', { class: 'btn btn--ghost btn--sm', onclick: () => { rooms = [...rooms, { name: '', gradeLevel: 'K', teacherEmail: '' }]; render(); } }, [el('span', { 'aria-hidden': 'true', html: icon('plus', 15) }), 'Add classroom']),
    ]),
    validate: () => {
      const bad = filled().find((r) => !r.name || !EMAIL_RX.test(r.teacherEmail));
      return bad ? `Classroom "${bad.name || '(no name)'}" needs a name and a valid teacher email.` : null;
    },
    commit: () => update({ classrooms: filled() }),
  };
}

export function channelsStep(state, update) {
  let ch = state.channels;
  const opt = (key, label, hint) => el('label', { class: 'check check--card' }, [
    el('input', { type: 'checkbox', checked: ch[key], onchange: (e) => { ch = { ...ch, [key]: e.target.checked }; } }),
    el('span', {}, [el('b', { text: label }), el('small', { class: 'helper', text: hint })]),
  ]);
  return {
    el: el('div', { class: 'checkgroup checkgroup--cards' }, [
      opt('schoolAnnouncements', 'School announcements', 'Everyone can read; admins post.'),
      opt('pta', 'PTA', 'Parents, teachers and students; PTA managers post.'),
      opt('classChannels', 'Class channels', 'One per classroom for its families; the teacher posts.'),
    ]),
    validate: () => null,
    commit: () => update({ channels: ch }),
  };
}

export function policiesToApi(p) {
  const disabled = [!p.studentDms ? 'dm.students' : null, !p.studentGroups ? 'groups.create' : null].filter(Boolean);
  return { student: { locked: {}, disabled } };
}
