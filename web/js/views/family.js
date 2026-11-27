// Family (parents): child cards → read-only chat viewer → parental controls.
import { el, avatar, spinner, empty, errorBox, toast, pageHead, tabs, switchEl, timeago, setUpdater } from '../ui.js';
import { api, seg } from '../api.js';
import { navigate } from '../router.js';
import { getSettings } from '../settingsStore.js';
import { convTitle, convAvatar } from './messages/list.js';
import { messageNode } from './messages/bubbles.js';
import { lockRow, FALLBACK_SCHEMA, groupSchema, groupLabel, preserveFocus } from './settings/controls.js';
import { parentCodeForm } from './parentCodeForm.js';

const CHILD_PAGES = [['messages', 'Messages'], ['announcements', 'Announcements'], ['events', 'Events'], ['rewards', 'Rewards']];
const LOCKABLE_GROUPS = ['Privacy', 'Quiet hours', 'Notifications'];

const holdDate = (until) => new Date(until).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
/** Error for a family request; a new-guardian safety hold (403 + holdUntil) gets a friendly message. */
function familyError(e) {
  const until = e?.data?.holdUntil;
  if (!until) return errorBox(e.message);
  return el('div', { class: 'error-box', role: 'status', text: `Access to this child's messages starts on ${holdDate(until)} (new-guardian safety hold).` });
}

function childCard(c) {
  return el('a', { href: '#/family/' + c._id, class: 'card child-card' }, [
    avatar(c.displayName, 56, c.photoURL),
    el('div', {}, [
      el('b', { class: 'child-card__name', text: c.displayName }),
      el('div', { class: 'helper', text: [c.gradeLevel ? 'Grade ' + c.gradeLevel : '', c.classroom?.name || ''].filter(Boolean).join(' · ') }),
      c.pendingUntil
        ? el('span', { class: 'chip chip--gold', text: 'Messages available ' + holdDate(c.pendingUntil) })
        : el('span', { class: 'chip chip--mute', text: `${c.conversationCount || 0} conversations` }),
    ]),
    el('span', { class: 'child-card__go', 'aria-hidden': 'true', icon: ['next', 18] }),
  ]);
}

function childrenList(body) {
  body.replaceChildren(spinner('Loading your children'));
  const addChild = el('div', { class: 'card', style: 'margin-top:16px' }, parentCodeForm({
    title: 'Add a child with a parent code',
    onLinked: ({ child }) => { toast(`Connected to ${child.displayName}`); childrenList(body); },
  }));
  api.get('/family/children').then(({ children = [] }) => {
    body.replaceChildren(children.length
      ? el('div', { class: 'grid grid--2' }, children.map(childCard))
      : empty('No children linked yet', 'Enter the parent code from your child’s school below, or ask the school to link you.'), addChild);
  }).catch((e) => body.replaceChildren(errorBox(e.message)));
}

// ---------- read-only chats ----------
function chatsTab(child, panel) {
  const list = el('nav', { class: 'msg__list', 'aria-label': child.displayName + "'s conversations" }, spinner('Loading'));
  const viewer = el('section', { class: 'msg__thread', 'aria-label': 'Conversation (read-only)' }, el('div', { class: 'thread__placeholder' }, empty('Pick a conversation', 'You can read, but not send or mark anything read.')));
  const wrap = el('div', { class: 'msg' }, [list, viewer]);
  const asChild = { _id: child._id, displayName: child.displayName };

  async function open(conv, rowEl) {
    list.querySelectorAll('.conv').forEach((n) => n.classList.toggle('active', n === rowEl));
    wrap.classList.add('thread-open');
    viewer.replaceChildren(spinner('Loading messages'));
    try {
      const { conversation, messages = [] } = await api.get(`/family/children/${seg(child._id)}/conversations/${seg(conv._id)}`);
      const log = el('div', { class: 'thread__log', role: 'log' }, messages.map((m, i) => messageNode({ msg: m, status: 'sent' }, { me: asChild, selfLabel: child.displayName, showName: conversation.type === 'group' && messages[i - 1]?.sender?._id !== m.sender?._id, onRetry: () => {} })));
      viewer.replaceChildren(
        el('div', { class: 'thread__head' }, [
          el('button', { class: 'iconbtn thread__back', 'aria-label': 'Back', icon: 'back', onclick: () => wrap.classList.remove('thread-open') }),
          convAvatar(conversation, asChild, 40),
          el('div', { class: 'thread__title' }, [el('b', { text: convTitle(conversation, asChild) }), el('small', { class: 'helper', text: 'Read-only' })]),
        ]),
        el('div', { class: 'thread__body' }, messages.length ? log : empty('No messages yet')),
        el('div', { class: 'compose compose--readonly' }, [el('span', { 'aria-hidden': 'true', icon: ['eye', 14] }), ' You are viewing ' + child.displayName + "'s chat. They are not notified."]),
      );
      const body = viewer.querySelector('.thread__body');
      body.scrollTop = body.scrollHeight;
    } catch (e) { viewer.replaceChildren(familyError(e)); }
  }

  api.get(`/family/children/${seg(child._id)}/conversations`).then(({ conversations = [] }) => {
    if (!conversations.length) { list.replaceChildren(el('div', { class: 'msg__empty' }, empty('No chats yet'))); return; }
    list.replaceChildren(...conversations.map((c) => {
      const rowEl = el('button', { class: 'conv', type: 'button' }, [
        convAvatar(c, asChild, 44),
        el('div', { class: 'conv__main' }, [el('div', { class: 'conv__name', text: convTitle(c, asChild) }), el('div', { class: 'conv__prev', text: c.lastMessagePreview || 'No messages yet' })]),
        el('small', { class: 'helper', text: c.lastMessageAt ? timeago(c.lastMessageAt) : '' }),
      ]);
      rowEl.addEventListener('click', () => open(c, rowEl));
      return rowEl;
    }));
  }).catch((e) => list.replaceChildren(familyError(e)));
  panel.replaceChildren(wrap);
}

// ---------- controls ----------
function featureRow(label, hint, enabled, onToggle) {
  return el('div', { class: 'setting-row' }, [
    el('div', {}, [el('b', { text: label }), hint ? el('small', { class: 'helper', text: hint }) : null]),
    switchEl({ checked: enabled, label, onchange: onToggle }),
  ]);
}

function controlsTab(child, panel) {
  panel.replaceChildren(spinner('Loading controls'));
  let controls = { locked: {}, disabled: [] };
  const toggleDisabled = (key, enabled) => {
    const disabled = enabled ? controls.disabled.filter((k) => k !== key) : [...new Set([...controls.disabled, key])];
    render({ ...controls, disabled });
  };
  async function save(btn) {
    btn.disabled = true;
    try { const d = await api.put(`/family/children/${seg(child._id)}/controls`, controls); toast('Controls saved'); render(d.controls || controls); }
    catch (e) { toast(e.message, 'err'); btn.disabled = false; }
  }
  function render(next) {
    controls = { locked: { ...(next.locked || {}) }, disabled: [...(next.disabled || [])] };
    const schema = (getSettings().schema.length ? getSettings().schema : FALLBACK_SCHEMA).filter((d) => LOCKABLE_GROUPS.includes(groupLabel(d.group)));
    const saveBtn = el('button', { class: 'btn btn--primary', text: 'Save controls' });
    saveBtn.addEventListener('click', () => save(saveBtn));
    preserveFocus(panel, () => panel.replaceChildren(el('div', { class: 'settings-stack' }, [
      el('section', { class: 'card settings-card' }, [
        el('h3', { text: 'Messaging' }),
        featureRow('Message other students', 'Chats with classmates. Teachers and you are always reachable.', !controls.disabled.includes('dm.students'), (on) => toggleDisabled('dm.students', on)),
        featureRow('Create group chats', null, !controls.disabled.includes('groups.create'), (on) => toggleDisabled('groups.create', on)),
      ]),
      el('section', { class: 'card settings-card' }, [el('h3', { text: 'Pages' }), ...CHILD_PAGES.map(([k, label]) => featureRow(label, null, !controls.disabled.includes(k), (on) => toggleDisabled(k, on)))]),
      ...groupSchema(schema).map(([group, defs]) => el('section', { class: 'card settings-card' }, [el('h3', { text: group }), el('p', { class: 'helper', text: 'Lock a setting to choose it for ' + child.displayName + '. Your school’s locks still win.' }), ...defs.map((d) => lockRow(d, controls.locked, (locked) => render({ ...controls, locked })))])),
      el('div', { class: 'row-actions' }, saveBtn),
    ])));
  }
  api.get(`/family/children/${seg(child._id)}/controls`).then((d) => render(d.controls || controls)).catch((e) => panel.replaceChildren(familyError(e)));
}

function childDetail(childId, body) {
  body.replaceChildren(spinner('Loading'));
  api.get('/family/children').then(({ children = [] }) => {
    const child = children.find((c) => c._id === childId);
    if (!child) { body.replaceChildren(errorBox('That child is not linked to your account.')); return; }
    const panel = el('div');
    const show = (t) => (t === 'controls' ? controlsTab(child, panel) : chatsTab(child, panel));
    body.replaceChildren(
      el('div', { class: 'family-head' }, [
        el('button', { class: 'btn btn--ghost btn--sm', onclick: () => navigate('/family') }, [el('span', { 'aria-hidden': 'true', icon: ['back', 15] }), 'All children']),
        avatar(child.displayName, 40, child.photoURL), el('b', { text: child.displayName }),
        tabs([['chats', 'Chats'], ['controls', 'Controls']], 'chats', show),
      ]),
      panel,
    );
    show('chats');
  }).catch((e) => body.replaceChildren(errorBox(e.message)));
}

export default function familyView({ params }) {
  const body = el('div');
  const root = el('div', {}, [pageHead('Family', 'See your children’s chats and choose their controls'), body]);
  const apply = (id) => (id ? childDetail(id, body) : childrenList(body));
  setUpdater(root, (ctx) => apply(ctx.params.childId));
  apply(params.childId);
  return root;
}
