// Setup wizard (admins): Organization → Policies → Classrooms → People → Channels → Review.
import { el, icon, spinner, errorBox, toast } from '../../ui.js';
import { api } from '../../api.js';
import { navigate } from '../../router.js';
import { markSetupComplete } from '../../session.js';
import { orgStep, policiesStep, classroomsStep, channelsStep, policiesToApi } from './steps.js';
import { rosterInput, importResult } from '../rosterImport.js';

const STEPS = [['org', 'Organization'], ['policies', 'Policies'], ['classrooms', 'Classrooms'], ['people', 'People'], ['channels', 'Channels'], ['review', 'Review']];

function peopleStep(state, update) {
  const input = rosterInput({ emailDomain: state.org.emailDomain, classroomNames: state.classrooms.map((c) => c.name), initialText: state.csvText });
  return {
    el: el('div', {}, [el('p', { class: 'helper', text: 'Add teachers, students and parents. You can skip this and import later from People.' }), input.el]),
    validate: () => null,
    commit: () => update({ csvText: input.text(), people: input.people(), invalidRows: input.parsed().rows.filter((r) => r.errors.length).length }),
  };
}

function reviewLines(state) {
  const roles = state.people.reduce((acc, p) => ({ ...acc, [p.role]: (acc[p.role] || 0) + 1 }), {});
  const channels = Object.entries({ schoolAnnouncements: 'School announcements', pta: 'PTA', classChannels: 'Class channels' }).filter(([k]) => state.channels[k]).map(([, v]) => v);
  const teacherEmails = new Set(state.people.filter((p) => p.role === 'teacher').map((p) => p.email));
  const unknownTeachers = state.classrooms.filter((c) => !teacherEmails.has(c.teacherEmail));
  return [
    ['Organization', `${state.org.name} (${state.org.type})${state.org.emailDomain ? ' · @' + state.org.emailDomain : ''}`],
    ['Student messages', `${state.policies.studentDms ? 'Students can' : 'Students cannot'} message each other; group chats ${state.policies.studentGroups ? 'on' : 'off'}`],
    ['Classrooms', state.classrooms.length ? state.classrooms.map((c) => c.name).join(', ') : 'None yet'],
    ['People', state.people.length ? Object.entries(roles).map(([r, n]) => `${n} ${r}${n === 1 ? '' : 's'}`).join(', ') + (state.invalidRows ? ` (${state.invalidRows} invalid rows skipped)` : '') : 'None yet'],
    ['Channels', channels.join(', ') || 'None'],
    unknownTeachers.length ? ['Heads up', `Teacher emails not in your roster: ${unknownTeachers.map((c) => c.teacherEmail).join(', ')}. They must already have accounts.`] : null,
  ].filter(Boolean);
}

function reviewStep(state, finish) {
  const out = el('div', { 'aria-live': 'polite' });
  const createBtn = el('button', { class: 'btn btn--primary' }, [el('span', { 'aria-hidden': 'true', html: icon('check', 16) }), 'Create everything']);
  createBtn.addEventListener('click', async () => {
    createBtn.disabled = true;
    out.replaceChildren(spinner('Setting up your organization'));
    try {
      const res = await api.post('/admin/onboarding', { org: state.org, policies: policiesToApi(state.policies), classrooms: state.classrooms, people: state.people, channels: state.channels });
      createBtn.hidden = true;
      out.replaceChildren(
        el('h3', { text: 'All set!' }),
        importResult(res),
        el('button', { class: 'btn btn--primary', onclick: finish }, [el('span', { 'aria-hidden': 'true', html: icon('next', 16) }), 'Go to Saphron Sua']),
      );
    } catch (e) {
      out.replaceChildren(errorBox(e.message));
      createBtn.disabled = false;
    }
  });
  return {
    el: el('div', {}, [el('dl', { class: 'review-list' }, reviewLines(state).flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })])), el('div', { class: 'row-actions row-actions--start' }, createBtn), out]),
    validate: () => null,
    commit: () => {},
  };
}

function progressRail(index, goTo) {
  return el('ol', { class: 'wizard__rail glass', 'aria-label': 'Setup progress' }, STEPS.map(([, label], i) => el('li', { class: 'wizard__step' + (i === index ? ' is-current' : '') + (i < index ? ' is-done' : '') }, [
    el('button', { type: 'button', disabled: i > index, 'aria-current': i === index ? 'step' : null, onclick: () => goTo(i) }, [
      el('span', { class: 'wizard__dot', 'aria-hidden': 'true', html: i < index ? icon('check', 12) : '' }, i < index ? [] : String(i + 1)),
      el('span', { class: 'wizard__label', text: label }),
    ]),
  ])));
}

export default function setupView() {
  let state = { org: null, policies: { studentDms: true, studentGroups: true }, classrooms: [], csvText: '', people: [], invalidRows: 0, channels: { schoolAnnouncements: true, pta: true, classChannels: true } };
  let index = 0;
  let step = null;
  const update = (patch) => { state = { ...state, ...patch }; };
  const root = el('div', { class: 'wizard' });
  const finish = () => { markSetupComplete(); toast('Welcome to Saphron Sua'); navigate('/'); };

  function render() {
    const key = STEPS[index][0];
    step = { org: orgStep, policies: policiesStep, classrooms: classroomsStep, people: peopleStep, channels: channelsStep }[key]?.(state, update) || reviewStep(state, finish);
    const back = el('button', { class: 'btn btn--ghost', disabled: index === 0, onclick: () => goTo(index - 1) }, [el('span', { 'aria-hidden': 'true', html: icon('back', 15) }), 'Back']);
    const next = key === 'review' ? null : el('button', { class: 'btn btn--primary', onclick: () => goTo(index + 1) }, ['Continue', el('span', { 'aria-hidden': 'true', html: icon('next', 15) })]);
    root.replaceChildren(
      el('div', { class: 'wizard__head' }, [
        el('div', {}, [el('span', { class: 'eyebrow', text: 'Set up Saphron Sua' }), el('h1', { class: 'display', text: STEPS[index][1] })]),
        el('button', { class: 'btn btn--ghost btn--sm', text: 'Skip for now', onclick: () => { markSetupComplete(); navigate('/'); } }),
      ]),
      progressRail(index, goTo),
      el('section', { class: 'card wizard__panel', 'aria-label': STEPS[index][1] }, step.el),
      el('div', { class: 'wizard__nav' }, [back, next]),
    );
    root.querySelector('.wizard__panel input, .wizard__panel select, .wizard__panel textarea')?.focus();
  }
  function goTo(i) {
    if (i > index) {
      const problem = step.validate();
      if (problem) { toast(problem, 'err'); return; }
    }
    step.commit();
    index = Math.max(0, Math.min(STEPS.length - 1, i));
    render();
  }

  root.replaceChildren(spinner('Loading'));
  api.get('/admin/school')
    .then(({ org }) => { update({ org: org || null }); render(); })
    .catch((e) => { root.replaceChildren(errorBox('Could not load your organization: ' + e.message)); });
  return root;
}
