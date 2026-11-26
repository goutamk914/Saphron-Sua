// "New channel" / "Edit channel" modal for announcement boards (admins and teachers).
import { el, modal, toast, field } from '../ui.js';
import { api, seg } from '../api.js';
import { recipientPicker } from './messages/compose.js';

const KINDS = [['announcement', 'School announcements'], ['pta', 'PTA'], ['class', 'Class']];
const POLICIES = [['admins', 'Admins only'], ['managers', 'Channel managers'], ['everyone', 'Everyone in the audience']];
const ROLES = [['student', 'Students'], ['parent', 'Parents'], ['teacher', 'Teachers'], ['admin', 'Admins']];
const PTA_DEFAULTS = { roles: ['parent', 'teacher', 'student'], policy: 'managers' };

function select(options, value) {
  return el('select', { class: 'select' }, options.map(([v, t]) => el('option', { value: v, text: t, selected: v === value })));
}
function checkGroup(name, options, checked) {
  return el('div', { class: 'checkgroup', role: 'group', 'aria-label': name }, options.map(([v, t]) =>
    el('label', { class: 'check' }, [el('input', { type: 'checkbox', value: v, checked: checked.includes(v) }), el('span', { text: t })])));
}
const checkedValues = (group) => [...group.querySelectorAll('input:checked')].map((i) => i.value);

async function loadClassrooms(profile) {
  if (profile.role === 'admin') return (await api.get('/admin/classrooms')).classrooms || [];
  const { user } = await api.get('/auth/me');
  return user.teachesClassrooms || [];
}

/**
 * @param {{ profile: object, channel?: object, onSaved: Function }} opts
 */
export function openChannelModal({ profile, channel, onSaved }) {
  const ch = channel?.channel || {};
  const name = el('input', { class: 'input', maxlength: '80', value: channel?.name || '', placeholder: 'e.g. Maplewood PTA' });
  const desc = el('input', { class: 'input', maxlength: '200', value: channel?.description || '', placeholder: 'What is this channel for?' });
  const kind = select(KINDS, ch.kind || (profile.role === 'teacher' ? 'class' : 'announcement'));
  const policy = select(POLICIES, ch.postingPolicy || 'admins');
  const roles = checkGroup('Audience roles', ROLES, ch.audience?.roles || ['parent', 'student', 'teacher']);
  const classSlot = el('div', { class: 'helper', text: 'Loading classrooms…' });
  const managers = recipientPicker({ multi: true });
  const managersField = field('Managers', managers.el, 'Managers can post when the policy is "Channel managers" (e.g. PTA officers).');

  kind.addEventListener('change', () => {
    if (kind.value !== 'pta') return;
    policy.value = PTA_DEFAULTS.policy;
    roles.querySelectorAll('input').forEach((i) => { i.checked = PTA_DEFAULTS.roles.includes(i.value); });
    managersField.hidden = false;
  });
  const syncManagers = () => { managersField.hidden = policy.value !== 'managers'; };
  policy.addEventListener('change', syncManagers);
  syncManagers();

  let classGroup = null;
  loadClassrooms(profile).then((list) => {
    classGroup = checkGroup('Classrooms', list.map((c) => [c._id, `${c.name}${c.gradeLevel ? ' (Grade ' + c.gradeLevel + ')' : ''}`]), (ch.audience?.classrooms || []).map(String));
    classSlot.replaceWith(list.length ? classGroup : el('div', { class: 'helper', text: 'No classrooms yet. Leave empty for the whole school.' }));
  }).catch((e) => { classSlot.textContent = 'Could not load classrooms: ' + e.message; });

  const submit = el('button', { class: 'btn btn--primary', text: channel ? 'Save channel' : 'Create channel' });
  const m = modal({
    title: channel ? 'Edit channel' : 'New channel',
    size: 'lg',
    body: [
      field('Name', name), field('Description', desc),
      el('div', { class: 'form-2col' }, [field('Kind', kind), field('Who can post', policy)]),
      managersField,
      field('Audience', roles, 'Who can see this channel.'),
      field('Classrooms', classSlot, 'Limit to specific classrooms (optional). Teachers can only pick their own.'),
    ],
    footer: [el('button', { class: 'btn btn--ghost', text: 'Cancel', onclick: () => m.close() }), submit],
  });

  submit.addEventListener('click', async () => {
    if (!name.value.trim()) { toast('Give the channel a name', 'err'); name.focus(); return; }
    const payload = {
      name: name.value.trim(), description: desc.value.trim(), kind: kind.value, postingPolicy: policy.value,
      managerIds: managers.getSelected().map((r) => r._id),
      audience: { roles: checkedValues(roles), classrooms: classGroup ? checkedValues(classGroup) : [] },
    };
    if (channel && !payload.managerIds.length) delete payload.managerIds;
    submit.disabled = true;
    try {
      const res = channel ? await api.patch('/channels/' + seg(channel._id), payload) : await api.post('/channels', payload);
      m.close();
      toast(channel ? 'Channel updated' : 'Channel created');
      onSaved(res.channel);
    } catch (e) { toast(e.message, 'err'); submit.disabled = false; }
  });
}
