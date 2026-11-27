// New DM / new group modals with recipient search and multi-select chips.
import { el, avatar, modal, toast, field, errorBox } from '../../ui.js';
import { api } from '../../api.js';
import { getState } from '../../auth.js';

const SEARCH_DEBOUNCE_MS = 250;
const SEARCH_MIN_CHARS = 2;

// General accounts can only message accepted contacts; school accounts follow their school's rules.
const noOneFoundText = () => (getState().profile?.role === 'member'
  ? 'No one found. You can message people who accepted your contact request. Add people in Contacts.'
  : 'No one found. You can only message people your school allows.');

/**
 * Searchable recipient picker (GET /api/messages/recipients?q=).
 * @param {{ multi: boolean, exclude?: string[], onChange?: Function }} opts
 */
export function recipientPicker({ multi, exclude = [], onChange }) {
  let selected = [];
  let timer = null;
  let seq = 0;
  const chips = el('div', { class: 'chips', 'aria-live': 'polite' });
  const results = el('div', { class: 'picker__results', role: 'listbox', 'aria-multiselectable': String(multi), 'aria-label': 'People you can message' });
  const input = el('input', { class: 'input', type: 'search', placeholder: 'Search by name', 'aria-label': 'Search people', autocomplete: 'off' });

  const isSelected = (r) => selected.some((x) => x._id === r._id);
  function setSelected(next) {
    selected = next;
    chips.replaceChildren(...selected.map((r) => el('span', { class: 'chip chip--gold chip--removable' }, [
      el('span', { text: r.displayName }),
      el('button', { class: 'chip__x', 'aria-label': 'Remove ' + r.displayName, icon: ['x', 12], onclick: () => setSelected(selected.filter((x) => x._id !== r._id)) }),
    ])));
    [...results.children].forEach((n) => { if (n.dataset.id) n.setAttribute('aria-selected', String(selected.some((x) => x._id === n.dataset.id))); });
    if (onChange) onChange(selected);
  }
  function toggle(r) {
    if (!multi) { setSelected([r]); return; }
    setSelected(isSelected(r) ? selected.filter((x) => x._id !== r._id) : [...selected, r]);
  }
  function resultRow(r) {
    const relation = r.relation && r.relation.toLowerCase() !== (r.role || '').toLowerCase() ? r.relation : '';
    const meta = [r.role, r.gradeLevel ? 'Grade ' + r.gradeLevel : '', relation].filter(Boolean).join(' · ');
    return el('button', { type: 'button', class: 'picker__row', role: 'option', 'aria-selected': String(isSelected(r)), dataset: { id: r._id }, onclick: () => toggle(r) }, [
      avatar(r.displayName, 34, r.photoURL),
      el('span', { class: 'picker__who' }, [el('b', { text: r.displayName }), el('small', { class: 'helper', text: meta })]),
      el('span', { class: 'picker__check', 'aria-hidden': 'true', icon: ['check', 16] }),
    ]);
  }
  async function search() {
    const mySeq = ++seq;
    // The server rejects 1-character searches for students; empty still lists contacts.
    if (input.value.trim().length === 1) {
      results.replaceChildren(el('div', { class: 'helper picker__none', text: 'Type at least ' + SEARCH_MIN_CHARS + ' characters to search.' }));
      return;
    }
    try {
      const { recipients = [] } = await api.get('/messages/recipients?q=' + encodeURIComponent(input.value.trim()));
      if (mySeq !== seq) return;
      const list = recipients.filter((r) => !exclude.includes(r._id));
      results.replaceChildren(...(list.length ? list.map(resultRow) : [el('div', { class: 'helper picker__none', text: noOneFoundText() })]));
    } catch (e) {
      if (mySeq === seq) results.replaceChildren(errorBox(e.message));
    }
  }
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, SEARCH_DEBOUNCE_MS); });
  search();
  return { el: el('div', { class: 'picker' }, [input, chips, results]), getSelected: () => selected, focus: () => input.focus() };
}

/** Opens the "New message" modal. Calls onCreated(conversationId). */
export function openNewMessage({ onCreated }) {
  const picker = recipientPicker({ multi: false });
  const body = el('textarea', { class: 'textarea', rows: '3', placeholder: 'Say hi (optional)' });
  const submit = el('button', { class: 'btn btn--primary', text: 'Start chat' });
  const m = modal({
    title: 'New message',
    body: [field('To', picker.el), field('Message', body)],
    footer: [el('button', { class: 'btn btn--ghost', text: 'Cancel', onclick: () => m.close() }), submit],
  });
  submit.addEventListener('click', async () => {
    const [to] = picker.getSelected();
    if (!to) { toast('Choose someone to message', 'err'); return; }
    submit.disabled = true;
    try {
      const payload = body.value.trim() ? { recipientId: to._id, body: body.value.trim() } : { recipientId: to._id };
      const { conversationId } = await api.post('/messages/conversations', payload);
      m.close();
      onCreated(conversationId);
    } catch (e) { toast(e.message, 'err'); submit.disabled = false; }
  });
}

/** Opens the "New group" modal. Calls onCreated(conversation). */
export function openNewGroup({ onCreated }) {
  const name = el('input', { class: 'input', maxlength: '80', placeholder: 'e.g. Science fair team' });
  const picker = recipientPicker({ multi: true });
  const submit = el('button', { class: 'btn btn--primary', text: 'Create group' });
  const m = modal({
    title: 'New group',
    size: 'lg',
    body: [field('Group name', name), field('Members', picker.el, 'You can add anyone you are allowed to message.')],
    footer: [el('button', { class: 'btn btn--ghost', text: 'Cancel', onclick: () => m.close() }), submit],
  });
  submit.addEventListener('click', async () => {
    const members = picker.getSelected();
    if (!name.value.trim()) { toast('Give the group a name', 'err'); name.focus(); return; }
    if (!members.length) { toast('Add at least one member', 'err'); return; }
    submit.disabled = true;
    try {
      const { conversation } = await api.post('/messages/groups', { name: name.value.trim(), memberIds: members.map((x) => x._id) });
      m.close();
      onCreated(conversation);
    } catch (e) { toast(e.message, 'err'); submit.disabled = false; }
  });
}
