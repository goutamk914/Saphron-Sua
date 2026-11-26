// Thread pane: live append, typing indicator, "Seen" receipts, optimistic send, scroll-up pagination.
import { el, setIcon, spinner, empty, errorBox, toast } from '../../ui.js';
import { api, seg } from '../../api.js';
import { navigate } from '../../router.js';
import { emit, request, isConnected, on } from '../../realtime.js';
import { setting } from '../../settingsStore.js';
import { refreshCounts } from '../../notifier.js';
import { convTitle, convAvatar } from './list.js';
import { messageNode, typingNode, seenNode, senderId } from './bubbles.js';
import { openGroupInfo } from './groupInfo.js';
import { askReason } from '../reasonPrompt.js';

const PAGE = 50;
const TYPING_THROTTLE_MS = 2000;
const TYPING_IDLE_MS = 4000;
const TYPING_TTL_MS = 6000;
const NEAR_BOTTOM_PX = 120;
const LOAD_OLDER_PX = 60;
// Admins opening a conversation they are not in must give a reason (server minimum, audit-logged).
const ACCESS_REASON_MIN = 10;
const HEADER_SAFE_RX = /^[\x20-\x7e]+$/;

const newClientId = () => 'c_' + (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

/** Throttled typing emitter: start at most every 2s, stop after 4s idle, on send and on blur. */
function typingEmitter(getId) {
  let lastStart = 0;
  let idle = null;
  let active = false;
  const send = (isTyping) => emit('typing', { conversationId: getId(), isTyping }, { volatile: true });
  function stop() {
    clearTimeout(idle);
    if (active) send(false);
    active = false; lastStart = 0;
  }
  function ping() {
    if (setting('privacy.typingIndicators', true) === false) return;
    const now = Date.now();
    if (!active || now - lastStart > TYPING_THROTTLE_MS) { send(true); lastStart = now; active = true; }
    clearTimeout(idle);
    idle = setTimeout(stop, TYPING_IDLE_MS);
  }
  return { ping, stop };
}

export function createThread({ me, list }) {
  const root = el('section', { class: 'msg__thread', 'aria-label': 'Conversation' });
  let s = null; // per-open state
  const typingEm = typingEmitter(() => s?.id);
  const accessReasons = new Map(); // conversationId -> reason given this session

  /** GET a conversation page, adding the admin access reason when one was given. */
  function fetchConversation(id, query) {
    const reason = accessReasons.get(id);
    const path = `/messages/conversations/${seg(id)}?${query}`;
    if (!reason) return api.get(path);
    // Headers must be Latin-1; fall back to the query parameter for other characters.
    if (HEADER_SAFE_RX.test(reason)) return api.get(path, { 'X-Access-Reason': reason });
    return api.get(`${path}&reason=${encodeURIComponent(reason)}`);
  }

  function requestAccessReason(id) {
    askReason({
      title: 'Reason needed to open this conversation',
      intro: 'You are not a participant in this conversation. Your reason is recorded in the audit log along with this access.',
      confirmLabel: 'Open conversation',
      min: ACCESS_REASON_MIN,
      placeholder: 'e.g. Reviewing a safety report about this chat',
      onSubmit: async (reason) => { accessReasons.set(id, reason); if (s?.id === id) { s = null; open(id); } },
    });
  }

  function placeholder() {
    root.replaceChildren(el('div', { class: 'thread__placeholder' }, empty('Select a conversation', 'Pick a chat on the left, or start a new one.')));
  }

  function header(conv) {
    const isGroup = conv.type === 'group';
    const others = (conv.participants || []).filter((p) => p._id !== me._id);
    const role = others[0]?.role || '';
    const sub = isGroup ? `${(conv.participants || []).length} members` : role.charAt(0).toUpperCase() + role.slice(1);
    s.presenceEl = el('span', { class: 'presence', hidden: true, text: 'Online' });
    const muteBtn = el('button', { class: 'iconbtn', 'aria-pressed': String(Boolean(conv.muted)), 'aria-label': conv.muted ? 'Unmute conversation' : 'Mute conversation', icon: conv.muted ? 'bellOff' : 'bell', onclick: () => toggleMute(muteBtn) });
    return el('div', { class: 'thread__head' }, [
      el('button', { class: 'iconbtn thread__back', 'aria-label': 'Back to conversations', icon: 'back', onclick: () => navigate('/messages') }),
      convAvatar(conv, me, 40),
      el('div', { class: 'thread__title' }, [el('b', { text: convTitle(conv, me) }), el('small', { class: 'helper' }, [sub, s.presenceEl])]),
      el('div', { class: 'thread__actions' }, [
        muteBtn,
        isGroup ? el('button', { class: 'iconbtn', 'aria-label': 'Group info', icon: 'info', onclick: openInfo }) : null,
      ]),
    ]);
  }

  async function toggleMute(btn) {
    const muted = !s.conv.muted;
    try {
      await api.post(`/messages/conversations/${seg(s.id)}/mute`, { muted });
      s.conv = { ...s.conv, muted };
      setIcon(btn, muted ? 'bellOff' : 'bell');
      btn.setAttribute('aria-pressed', String(muted));
      btn.setAttribute('aria-label', muted ? 'Unmute conversation' : 'Mute conversation');
      list.patch(s.id, { muted });
      toast(muted ? 'Conversation muted' : 'Conversation unmuted');
    } catch (e) { toast(e.message, 'err'); }
  }

  function openInfo() {
    openGroupInfo({
      conversation: s.conv, me,
      onChanged: (conversation) => { list.upsert(conversation); if (s?.id === conversation._id) { s.conv = { ...s.conv, ...conversation }; s.headSlot.replaceChildren(header(s.conv)); } },
      onLeft: (id) => { list.remove(id); navigate('/messages'); },
    });
  }

  // ---------- rendering ----------
  function nodeFor(entry, prevEntry) {
    const showName = s.conv.type === 'group' && (!prevEntry || senderId(prevEntry.msg) !== senderId(entry.msg));
    return messageNode(entry, { me, showName, onRetry: retry });
  }
  function renderAll() {
    s.log.replaceChildren(...s.entries.map((e, i) => nodeFor(e, s.entries[i - 1])));
    if (s.hasMore) s.log.prepend(el('div', { class: 'thread__more', text: 'Scroll up for earlier messages' }));
    updateSeen();
  }
  const nearBottom = () => s.scroller.scrollHeight - s.scroller.scrollTop - s.scroller.clientHeight < NEAR_BOTTOM_PX;
  const toBottom = () => { s.scroller.scrollTop = s.scroller.scrollHeight; };

  function appendEntry(entry) {
    const stick = nearBottom() || senderId(entry.msg) === me._id;
    s.entries = [...s.entries, entry];
    s.log.appendChild(nodeFor(entry, s.entries[s.entries.length - 2]));
    updateSeen();
    if (stick) toBottom();
  }
  function replaceEntry(clientId, entry) {
    s.entries = s.entries.map((e) => (e.msg.clientId === clientId ? entry : e));
    const idx = s.entries.findIndex((e) => e.msg.clientId === clientId);
    const old = s.log.querySelector(`[data-client-id="${CSS.escape(clientId)}"]`);
    if (old && idx >= 0) old.replaceWith(nodeFor(entry, s.entries[idx - 1]));
    updateSeen();
  }

  function updateSeen() {
    s.log.querySelector('.receipt')?.remove();
    if (s.conv.type !== 'dm') return;
    const lastMine = [...s.entries].reverse().find((e) => e.status === 'sent' && senderId(e.msg) === me._id);
    if (!lastMine || s.entries[s.entries.length - 1] !== lastMine) return;
    const seen = (lastMine.msg.readBy || []).some((id) => id !== me._id);
    s.log.appendChild(seenNode(seen ? 'Seen' : 'Delivered'));
  }

  function renderTyping() {
    const names = [...s.typers.values()].map((t) => t.name);
    s.typingSlot.replaceChildren(...[typingNode(names, s.conv.type === 'group')].filter(Boolean));
    if (names.length && nearBottom()) toBottom();
  }

  // ---------- sending ----------
  async function deliver(entry) {
    try {
      const { message } = await api.post(`/messages/conversations/${seg(s.id)}/messages`, { body: entry.msg.body, clientId: entry.msg.clientId });
      if (!s) return;
      const already = s.entries.some((e) => e.msg._id === message._id && e.msg.clientId !== entry.msg.clientId);
      if (already) { s.entries = s.entries.filter((e) => e.msg.clientId !== entry.msg.clientId); renderAll(); return; }
      replaceEntry(entry.msg.clientId, { msg: { ...message, clientId: entry.msg.clientId }, status: 'sent' });
    } catch (e) {
      if (!s) return;
      replaceEntry(entry.msg.clientId, { ...entry, status: 'failed' });
      toast(e.message, 'err');
    }
  }
  function retry(entry) { const again = { ...entry, status: 'pending' }; replaceEntry(entry.msg.clientId, again); deliver(again); }

  function send() {
    const body = s.input.value.trim();
    if (!body) return;
    typingEm.stop();
    s.input.value = '';
    autosize(s.input);
    const entry = { msg: { clientId: newClientId(), body, sender: { _id: me._id, displayName: me.displayName }, createdAt: new Date().toISOString(), kind: 'text' }, status: 'pending' };
    appendEntry(entry);
    deliver(entry);
  }
  function autosize(t) { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 140) + 'px'; }

  function composer(conv) {
    if (conv.canPost === false || conv.type === 'channel' || conv.type === 'broadcast') {
      return el('div', { class: 'compose compose--readonly', text: 'This conversation is read-only.' });
    }
    s.input = el('textarea', { class: 'textarea compose__input', rows: '1', 'aria-label': 'Message', placeholder: 'Send a chat' });
    s.input.addEventListener('input', () => { autosize(s.input); if (s.input.value.trim()) typingEm.ping(); else typingEm.stop(); });
    s.input.addEventListener('blur', () => typingEm.stop());
    s.input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
    return el('div', {}, [
      el('div', { class: 'compose' }, [s.input, el('button', { class: 'btn btn--primary compose__send', 'aria-label': 'Send', icon: ['send', 16], onclick: send })]),
    ]);
  }

  // ---------- loading ----------
  async function loadOlder() {
    if (!s || !s.hasMore || s.loadingOlder) return;
    s.loadingOlder = true;
    const oldest = s.entries.find((e) => e.msg.createdAt)?.msg.createdAt;
    const id = s.id;
    try {
      const d = await fetchConversation(id, `before=${encodeURIComponent(oldest)}&limit=${PAGE}`);
      if (!s || s.id !== id) return;
      const prevHeight = s.scroller.scrollHeight;
      s.entries = [...(d.messages || []).map((msg) => ({ msg, status: 'sent' })), ...s.entries];
      s.hasMore = Boolean(d.hasMore);
      renderAll();
      s.scroller.scrollTop += s.scroller.scrollHeight - prevHeight;
    } catch (e) { toast('Could not load earlier messages: ' + e.message, 'err'); }
    finally { if (s) s.loadingOlder = false; }
  }

  function markRead() {
    if (!s || document.hidden) return;
    if (isConnected()) emit('read', { conversationId: s.id });
    else api.post(`/messages/conversations/${seg(s.id)}/read`).catch(() => {});
    list.patch(s.id, { unreadCount: 0 });
    refreshCounts(['messages', 'notifications']);
  }

  function build(conv, messages, hasMore) {
    s.conv = conv;
    s.entries = messages.map((msg) => ({ msg, status: 'sent' }));
    s.hasMore = hasMore;
    s.headSlot = el('div', {}, header(conv));
    s.log = el('div', { class: 'thread__log', role: 'log', 'aria-live': 'polite', 'aria-label': 'Messages' });
    s.typingSlot = el('div', { class: 'thread__typing' });
    s.scroller = el('div', { class: 'thread__body' }, [s.log, s.typingSlot]);
    s.scroller.addEventListener('scroll', () => { if (s.scroller.scrollTop < LOAD_OLDER_PX) loadOlder(); });
    root.replaceChildren(s.headSlot, s.scroller, composer(conv));
    renderAll();
    toBottom();
    queryPresence(conv);
  }

  async function queryPresence(conv) {
    const other = conv.type === 'dm' ? (conv.participants || []).find((p) => p._id !== me._id) : null;
    if (!other) return;
    const res = await request('presence:query', { userIds: [other._id] });
    if (s && res) s.presenceEl.hidden = !res[other._id];
  }

  async function open(id) {
    if (s?.id === id) return;
    close();
    s = { id, entries: [], typers: new Map() };
    root.replaceChildren(spinner('Loading messages'));
    try {
      const d = await fetchConversation(id, `limit=${PAGE}`);
      if (s?.id !== id) return;
      build(d.conversation, d.messages || [], Boolean(d.hasMore));
      list.patch(id, { unreadCount: 0 });
      refreshCounts(['messages', 'notifications']);
    } catch (e) {
      if (s?.id !== id) return;
      const needsReason = Boolean(e.data?.reasonRequired);
      if (needsReason) accessReasons.delete(id);
      root.replaceChildren(el('div', { class: 'thread__placeholder' }, [
        errorBox(needsReason ? 'You are not a participant in this conversation. Opening it requires a reason, which is recorded in the audit log.' : e.message),
        needsReason ? el('button', { class: 'btn btn--primary btn--sm', text: 'Give a reason and open', onclick: () => requestAccessReason(id) }) : null,
        el('button', { class: 'btn btn--ghost btn--sm', text: 'Back to messages', onclick: () => navigate('/messages') }),
      ]));
      if (needsReason) requestAccessReason(id);
    }
  }

  /** Refetches the open thread (after a reconnect, to pick up anything missed). */
  function reload() {
    const id = s?.id;
    if (!id) return;
    close();
    open(id);
  }

  function close() {
    typingEm.stop();
    if (s) s.typers.forEach((t) => clearTimeout(t.timer));
    s = null;
    placeholder();
  }

  // ---------- realtime ----------
  function onMessage({ conversationId, message }) {
    if (!s?.conv || conversationId !== s.id || !message) return;
    if (s.entries.some((e) => e.msg._id === message._id)) return;
    const pending = message.clientId && s.entries.find((e) => e.msg.clientId === message.clientId);
    if (pending) { replaceEntry(message.clientId, { msg: message, status: 'sent' }); return; }
    clearTyper(senderId(message));
    appendEntry({ msg: message, status: 'sent' });
    if (senderId(message) !== me._id) markRead();
  }
  function clearTyper(userId) {
    const t = s?.typers.get(userId);
    if (!t) return;
    clearTimeout(t.timer);
    s.typers.delete(userId);
    renderTyping();
  }
  function onTyping({ conversationId, user, isTyping }) {
    if (!s?.conv || conversationId !== s.id || !user || user._id === me._id) return;
    clearTyper(user._id);
    if (!isTyping) return;
    const timer = setTimeout(() => clearTyper(user._id), TYPING_TTL_MS);
    s.typers.set(user._id, { name: (user.displayName || 'Someone').split(' ')[0], timer });
    renderTyping();
  }
  function onRead({ conversationId, userId }) {
    if (!s?.conv || conversationId !== s.id || userId === me._id) return;
    s.entries = s.entries.map((e) => (senderId(e.msg) === me._id && !(e.msg.readBy || []).includes(userId) ? { ...e, msg: { ...e.msg, readBy: [...(e.msg.readBy || []), userId] } } : e));
    updateSeen();
  }
  function onConversationUpdated({ conversation }) {
    if (!s?.conv || conversation?._id !== s.id) return;
    s.conv = { ...s.conv, ...conversation };
    s.headSlot.replaceChildren(header(s.conv));
  }
  function onPresence({ userId, online }) {
    const other = s?.conv?.type === 'dm' ? (s.conv.participants || []).find((p) => p._id !== me._id) : null;
    if (other && other._id === userId) s.presenceEl.hidden = !online;
  }

  const onVisible = () => { if (!document.hidden && s?.conv) markRead(); };
  document.addEventListener('visibilitychange', onVisible);
  const offPresence = on('presence', onPresence);
  function destroy() { close(); document.removeEventListener('visibilitychange', onVisible); offPresence(); }

  placeholder();
  return { el: root, open, close, reload, destroy, onMessage, onTyping, onRead, onConversationUpdated, currentId: () => s?.id || null };
}
