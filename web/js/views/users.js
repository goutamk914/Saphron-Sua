// People (admins): roles, activation, classroom placement, guardian links, roster import.
import { el, icon, avatar, spinner, empty, errorBox, toast, pageHead, tabs } from '../ui.js';
import { api } from '../api.js';
import { openRosterImport } from './rosterImport.js';
import { openAddUser, openNewClassroom, openGuardians } from './peopleActions.js';

const SEARCH_DEBOUNCE_MS = 250;
const PENDING = 'pending';
// Roles an admin can grant to a self-signup (never admin through approval).
const APPROVE_ROLES = ['parent', 'teacher', 'student'];
const idOf = (x) => (x && typeof x === 'object' ? x._id : x);

async function moveToClassroom(user, toId, classrooms) {
  const fromId = idOf(user.classroom) || classrooms.find((c) => (c.students || []).some((s) => idOf(s) === user._id))?._id;
  if (fromId && fromId !== toId) await api.patch('/admin/classrooms/' + fromId, { removeStudentIds: [user._id] });
  if (toId) await api.patch('/admin/classrooms/' + toId, { addStudentIds: [user._id] });
}

function classroomSelect(user, classrooms, reload) {
  const current = idOf(user.classroom) || classrooms.find((c) => (c.students || []).some((s) => idOf(s) === user._id))?._id || '';
  const sel = el('select', { class: 'select select--sm', 'aria-label': 'Classroom for ' + user.displayName }, [
    el('option', { value: '', text: 'No classroom' }),
    ...classrooms.map((c) => el('option', { value: c._id, text: c.name, selected: c._id === current })),
  ]);
  sel.addEventListener('change', async () => {
    sel.disabled = true;
    try { await moveToClassroom({ ...user, classroom: current }, sel.value, classrooms); toast('Classroom updated'); reload(); }
    catch (e) { toast(e.message, 'err'); sel.value = current; }
    finally { sel.disabled = false; }
  });
  return sel;
}

function userRow(u, ctx) {
  const roleSel = el('select', { class: 'select select--sm', 'aria-label': 'Role for ' + u.displayName }, ['admin', 'teacher', 'parent', 'student'].map((r) => el('option', { value: r, text: r, selected: r === u.role })));
  roleSel.addEventListener('change', async () => {
    try { await api.patch('/admin/users/' + u._id, { role: roleSel.value }); toast('Role updated'); ctx.reload(); }
    catch (e) { toast(e.message, 'err'); roleSel.value = u.role; }
  });
  const isStudent = u.role === 'student';
  return el('div', { class: 'row person-row' }, [
    avatar(u.displayName, 40),
    el('div', { class: 'row__main' }, [
      el('b', { text: u.displayName + (u.isActive === false ? ' (inactive)' : '') }),
      el('small', { text: u.email + (u.gradeLevel ? ' · Grade ' + u.gradeLevel : '') }),
    ]),
    el('div', { class: 'person-row__actions' }, [
      isStudent ? classroomSelect(u, ctx.classrooms, ctx.reload) : null,
      isStudent ? el('button', { class: 'btn btn--ghost btn--sm', onclick: () => openGuardians({ student: u, onDone: ctx.reload }) }, [el('span', { 'aria-hidden': 'true', html: icon('heart', 14) }), `Guardians (${(u.guardians || []).length})`]) : null,
      roleSel,
      el('button', { class: 'btn btn--ghost btn--sm', text: u.isActive === false ? 'Reactivate' : 'Deactivate', onclick: async () => {
        try { await api.patch('/admin/users/' + u._id, { isActive: u.isActive === false }); ctx.reload(); } catch (e) { toast(e.message, 'err'); }
      } }),
    ]),
  ]);
}

/** A self-signup waiting for approval: pick a role and approve, or reject. */
function pendingRow(u, ctx) {
  const roleSel = el('select', { class: 'select select--sm', 'aria-label': 'Role to approve ' + u.displayName },
    APPROVE_ROLES.map((r) => el('option', { value: r, text: r, selected: r === 'parent' })));
  const act = async (fn, okMsg) => {
    try { await fn(); toast(okMsg); ctx.reload(); } catch (e) { toast(e.message, 'err'); }
  };
  const approve = () => act(() => api.post('/admin/users/' + u._id + '/approve', { role: roleSel.value }), 'Approved as ' + roleSel.value);
  const reject = () => {
    if (!window.confirm('Reject ' + u.email + '? They will not be able to sign in.')) return;
    act(() => api.del('/admin/users/' + u._id), 'Signup rejected');
  };
  return el('div', { class: 'row person-row' }, [
    avatar(u.displayName, 40),
    el('div', { class: 'row__main' }, [
      el('b', { text: u.displayName }),
      el('small', { text: u.email + ' · signed up ' + new Date(u.createdAt).toLocaleDateString() }),
    ]),
    el('div', { class: 'person-row__actions' }, [
      roleSel,
      el('button', { class: 'btn btn--primary btn--sm', text: 'Approve', onclick: approve }),
      el('button', { class: 'btn btn--ghost btn--sm', text: 'Reject', onclick: reject }),
    ]),
  ]);
}

export default function usersView() {
  let role = '';
  let q = '';
  let classrooms = [];
  let org = null;
  const wrap = el('div', {}, spinner('Loading people'));
  const classSummary = el('div', { class: 'helper class-summary' });

  async function loadClassrooms() {
    try { classrooms = (await api.get('/admin/classrooms')).classrooms || []; }
    catch (e) { classrooms = []; classSummary.textContent = 'Classrooms unavailable: ' + e.message; return; }
    classSummary.textContent = classrooms.length ? `${classrooms.length} classroom${classrooms.length === 1 ? '' : 's'}: ` + classrooms.map((c) => `${c.name} (${c.teacher?.displayName || 'no teacher'}, ${(c.students || []).length} students)`).join(' · ') : 'No classrooms yet.';
  }
  async function load() {
    const isPending = role === PENDING;
    const p = new URLSearchParams();
    if (isPending) p.set('pending', 'true');
    else if (role) p.set('role', role);
    if (q) p.set('q', q);
    try {
      const [{ users = [] }] = await Promise.all([api.get('/admin/users?' + p.toString()), loadClassrooms()]);
      const ctx = { classrooms, reload: load };
      const rowFor = isPending ? pendingRow : userRow;
      const none = isPending ? empty('No one is waiting', 'New self-signups appear here for approval.') : empty('No people found', 'Try a different search, add someone, or import a roster.');
      wrap.replaceChildren(users.length ? el('div', { class: 'card card--pad0' }, el('div', { class: 'list list--pad' }, users.map((u) => rowFor(u, ctx)))) : none);
    } catch (e) { wrap.replaceChildren(errorBox(e.message)); }
  }
  api.get('/admin/school').then((d) => { org = d.org; }).catch(() => {});

  let timer = null;
  const search = el('input', { class: 'input', type: 'search', placeholder: 'Search name or email…', 'aria-label': 'Search people' });
  search.addEventListener('input', () => { q = search.value.trim(); clearTimeout(timer); timer = setTimeout(load, SEARCH_DEBOUNCE_MS); });
  const roleTabs = tabs([['', 'All'], ['admin', 'Admins'], ['teacher', 'Teachers'], ['parent', 'Parents'], ['student', 'Students'], [PENDING, 'Pending approval']], role, (r) => { role = r; load(); });

  const btn = (ic, label, cls, onclick) => el('button', { class: 'btn ' + cls, onclick }, [el('span', { 'aria-hidden': 'true', html: icon(ic, 16) }), label]);
  const actions = [
    btn('upload', 'Import roster', 'btn--ghost', () => openRosterImport({ emailDomain: org?.emailDomain, classroomNames: classrooms.map((c) => c.name), onDone: load })),
    btn('building', 'New classroom', 'btn--ghost', async () => {
      try { const { users = [] } = await api.get('/admin/users?role=teacher'); openNewClassroom({ teachers: users, onDone: load }); } catch (e) { toast(e.message, 'err'); }
    }),
    btn('plus', 'Add person', 'btn--primary', () => openAddUser({ onDone: load })),
  ];

  const root = el('div', {}, [
    pageHead('People', 'Accounts, roles, classrooms and guardians', actions),
    el('div', { class: 'toolbar' }, [el('div', { class: 'toolbar__grow' }, search), roleTabs]),
    classSummary,
    wrap,
  ]);
  load();
  return root;
}
