// Group info drawer: members, add/remove (group admins), rename, mute, leave.
import { el, avatar, modal, toast, field } from '../../ui.js';
import { api, seg } from '../../api.js';
import { recipientPicker } from './compose.js';

const idOf = (x) => (x && typeof x === 'object' ? x._id : x);

async function patchGroup(id, body) {
  const { conversation } = await api.patch('/messages/groups/' + seg(id), body);
  return conversation;
}

function memberRow(p, { conv, me, isAdmin, onRemove }) {
  const isGroupAdmin = (conv.admins || []).map(idOf).includes(p._id);
  const canRemove = isAdmin && p._id !== me._id;
  return el('div', { class: 'row' }, [
    avatar(p.displayName, 36, p.photoURL),
    el('div', { class: 'row__main' }, [
      el('b', { text: p._id === me._id ? p.displayName + ' (you)' : p.displayName }),
      el('small', { text: [p.role, isGroupAdmin ? 'group admin' : ''].filter(Boolean).join(' · ') }),
    ]),
    canRemove ? el('button', { class: 'btn btn--ghost btn--sm', text: 'Remove', 'aria-label': 'Remove ' + p.displayName, onclick: () => onRemove(p) }) : null,
  ]);
}

/**
 * @param {{ conversation: object, me: object, onChanged: Function, onLeft: Function }} opts
 */
export function openGroupInfo({ conversation, me, onChanged, onLeft }) {
  let conv = conversation;
  const isAdmin = (conv.admins || []).map(idOf).includes(me._id);
  const members = el('div', { class: 'list' });
  const addSlot = el('div');
  const countEl = el('b');
  const nameInput = el('input', { class: 'input', value: conv.name || '', maxlength: '80', disabled: !isAdmin, 'aria-label': 'Group name' });

  const apply = (next) => { conv = { ...conv, ...next }; onChanged(conv); renderMembers(); };
  async function run(fn, okMsg) {
    try { apply(await fn()); if (okMsg) toast(okMsg); } catch (e) { toast(e.message, 'err'); }
  }
  function renderMembers() {
    countEl.textContent = `Members (${(conv.participants || []).length})`;
    members.replaceChildren(...(conv.participants || []).map((p) => memberRow(p, {
      conv, me, isAdmin,
      onRemove: (p2) => run(() => patchGroup(conv._id, { removeMemberIds: [p2._id] }), p2.displayName + ' removed'),
    })));
  }
  function showAdd() {
    const picker = recipientPicker({ multi: true, exclude: (conv.participants || []).map((p) => p._id) });
    addSlot.replaceChildren(el('div', { class: 'card card--inset' }, [
      picker.el,
      el('div', { class: 'row-actions' }, [
        el('button', { class: 'btn btn--ghost btn--sm', text: 'Cancel', onclick: () => addSlot.replaceChildren() }),
        el('button', { class: 'btn btn--primary btn--sm', text: 'Add', onclick: async () => {
          const ids = picker.getSelected().map((r) => r._id);
          if (!ids.length) { toast('Pick at least one person', 'err'); return; }
          await run(() => patchGroup(conv._id, { addMemberIds: ids }), 'Members added');
          addSlot.replaceChildren();
        } }),
      ]),
    ]));
    picker.focus();
  }
  async function leave() {
    if (!window.confirm('Leave this group? You will stop getting its messages.')) return;
    try {
      await api.post(`/messages/groups/${seg(conv._id)}/leave`);
      m.close();
      toast('You left the group');
      onLeft(conv._id);
    } catch (e) { toast(e.message, 'err'); }
  }
  async function toggleMute(checked) {
    try { await api.post(`/messages/conversations/${seg(conv._id)}/mute`, { muted: checked }); apply({ muted: checked }); }
    catch (e) { toast(e.message, 'err'); }
  }

  const muteBox = el('input', { type: 'checkbox', role: 'switch', class: 'switch__input', checked: Boolean(conv.muted), 'aria-label': 'Mute notifications', onchange: (e) => toggleMute(e.target.checked) });
  renderMembers();
  const m = modal({
    title: 'Group info',
    size: 'drawer',
    body: [
      field('Name', el('div', { class: 'inline-form' }, [
        nameInput,
        isAdmin ? el('button', { class: 'btn btn--ghost btn--sm', text: 'Save', onclick: () => {
          if (!nameInput.value.trim()) { toast('Name cannot be empty', 'err'); return; }
          run(() => patchGroup(conv._id, { name: nameInput.value.trim() }), 'Group renamed');
        } }) : null,
      ])),
      el('label', { class: 'setting-row' }, [el('span', { text: 'Mute notifications' }), el('span', { class: 'switch' }, [muteBox, el('span', { class: 'switch__track', 'aria-hidden': 'true' })])]),
      el('div', { class: 'drawer__section' }, [
        el('div', { class: 'drawer__sectionhead' }, [
          countEl,
          isAdmin ? el('button', { class: 'btn btn--ghost btn--sm', onclick: showAdd }, [el('span', { 'aria-hidden': 'true', icon: ['userPlus', 15] }), 'Add']) : null,
        ]),
        addSlot,
        members,
      ]),
      el('button', { class: 'btn btn--danger', onclick: leave }, [el('span', { 'aria-hidden': 'true', icon: ['logout', 15] }), 'Leave group']),
    ],
  });
}
