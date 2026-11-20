// Messages page: conversation list + live thread, wired to realtime events.
import { el, icon, pageHead, onUnmount, setUpdater } from '../../ui.js';
import { navigate } from '../../router.js';
import { on } from '../../realtime.js';
import { isDisabled } from '../../settingsStore.js';
import { createConversationList } from './list.js';
import { createThread } from './thread.js';
import { openNewMessage, openNewGroup } from './compose.js';
import { studentNote } from './bubbles.js';

function headerActions(list) {
  const newGroup = isDisabled('groups.create') ? null : el('button', {
    class: 'btn btn--ghost',
    onclick: () => openNewGroup({ onCreated: (conversation) => { list.upsert(conversation); navigate('/messages/' + conversation._id); } }),
  }, [el('span', { 'aria-hidden': 'true', html: icon('users', 16) }), 'New group']);
  const newDm = el('button', {
    class: 'btn btn--primary',
    onclick: () => openNewMessage({ onCreated: (id) => { list.load(); navigate('/messages/' + id); } }),
  }, [el('span', { 'aria-hidden': 'true', html: icon('plus', 16) }), 'New message']);
  return [newGroup, newDm];
}

export default function messagesView({ params, profile }) {
  const me = profile;
  let activeId = params.id || null;
  const list = createConversationList({ me, getActiveId: () => activeId });
  const thread = createThread({ me, list });
  const wrap = el('div', { class: 'msg' }, [list.el, thread.el]);

  function apply() {
    wrap.classList.toggle('thread-open', Boolean(activeId));
    list.render();
    if (activeId) thread.open(activeId);
    else thread.close();
  }

  const root = el('div', { class: 'msgpage' }, [
    pageHead('Messages', 'Chats and groups', headerActions(list)),
    me.role === 'student' ? studentNote() : null,
    wrap,
  ]);

  const offs = [
    on('message:new', (p) => { list.onMessage(p); thread.onMessage(p); }),
    on('typing', (p) => { list.setTyping(p); thread.onTyping(p); }),
    on('read', (p) => thread.onRead(p)),
    on('conversation:new', ({ conversation }) => list.upsert(conversation)),
    on('conversation:updated', (p) => { list.upsert(p.conversation); thread.onConversationUpdated(p); }),
    on('_status', ({ reconnect }) => { if (reconnect) { list.load(); thread.reload(); } }),
  ];
  onUnmount(root, () => { offs.forEach((off) => off()); thread.destroy(); list.destroy(); });
  setUpdater(root, (ctx) => { activeId = ctx.params.id || null; apply(); });

  list.load();
  apply();
  return root;
}
