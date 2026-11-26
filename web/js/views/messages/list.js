// Conversation list: live re-sorting, unread counts and "typing…" previews.
import { el, avatar, spinner, empty, errorBox, timeago } from '../../ui.js';
import { api } from '../../api.js';

const TYPING_TTL_MS = 6000;

const idOf = (x) => (x && typeof x === 'object' ? x._id : x);
const byRecent = (a, b) => new Date(b.lastMessageAt || 0) - new Date(a.lastMessageAt || 0);

/** Display title for a conversation from my point of view. */
export function convTitle(c, me) {
  if (c.type === 'group' || c.type === 'channel') return c.name || 'Group';
  if (c.type === 'broadcast') return c.subject || c.name || 'Announcement';
  const others = c.others?.length ? c.others : (c.participants || []).filter((p) => idOf(p) !== me._id);
  return others.map((o) => o.displayName).join(', ') || 'Conversation';
}

export function convAvatar(c, me, size) {
  if (c.type === 'group') {
    const node = el('div', { class: 'avatar avatar--group', 'aria-hidden': 'true', style: `width:${size}px;height:${size}px`, icon: ['users', Math.round(size * 0.45)] });
    return node;
  }
  if (c.type === 'broadcast' || c.type === 'channel') {
    return el('div', { class: 'avatar avatar--channel', 'aria-hidden': 'true', style: `width:${size}px;height:${size}px`, icon: ['megaphone', Math.round(size * 0.42)] });
  }
  const others = c.others?.length ? c.others : (c.participants || []).filter((p) => idOf(p) !== me._id);
  return avatar(convTitle(c, me), size, others.length === 1 ? others[0]?.photoURL : null);
}

export function typingLabel(names, isGroup) {
  if (!names.length) return '';
  if (!isGroup) return 'typing…';
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  return 'Several people are typing…';
}

export function createConversationList({ me, getActiveId }) {
  let convs = [];
  let loaded = false;
  const typing = new Map(); // conversationId -> Map(userId -> { name, timer })
  const root = el('nav', { class: 'msg__list', 'aria-label': 'Conversations' }, spinner('Loading conversations'));

  function typingNames(id) {
    return [...(typing.get(id) || new Map()).values()].map((t) => t.name.split(' ')[0]);
  }

  function row(c) {
    const active = c._id === getActiveId();
    const names = typingNames(c._id);
    const unread = active ? 0 : c.unreadCount || 0;
    const preview = names.length ? typingLabel(names, c.type === 'group') : (c.lastMessagePreview || 'No messages yet');
    const av = convAvatar(c, me, 48);
    av.classList.add('conv__av');
    return el('a', { href: '#/messages/' + c._id, class: 'conv' + (active ? ' active' : '') + (unread ? ' is-unread' : ''), 'aria-current': active ? 'page' : null }, [
      av,
      el('div', { class: 'conv__main' }, [
        el('div', { class: 'conv__name' }, [
          el('span', { text: convTitle(c, me) }),
          c.muted ? el('span', { class: 'conv__muted', title: 'Muted', icon: ['bellOff', 13] }) : null,
        ]),
        el('div', { class: 'conv__prev' + (names.length ? ' is-typing' : '') + (unread ? ' unread' : ''), text: preview }),
      ]),
      el('div', { class: 'conv__side' }, [
        el('small', { class: 'helper', text: c.lastMessageAt ? timeago(c.lastMessageAt) : '' }),
        unread ? el('span', { class: 'conv__count', 'aria-label': unread + ' unread', text: unread > 99 ? '99+' : String(unread) }) : null,
      ]),
    ]);
  }

  function render() {
    if (!loaded) return;
    if (!convs.length) { root.replaceChildren(el('div', { class: 'msg__empty' }, empty('No conversations yet', 'Start a new message or group.'))); return; }
    root.replaceChildren(...convs.map(row));
  }

  async function load() {
    try {
      const { conversations = [] } = await api.get('/messages/conversations');
      convs = [...conversations].sort(byRecent);
      loaded = true;
      render();
    } catch (e) {
      root.replaceChildren(el('div', { class: 'msg__empty' }, [errorBox(e.message), el('button', { class: 'btn btn--ghost btn--sm', text: 'Try again', onclick: load })]));
    }
  }

  function clearTyping(conversationId, userId) {
    const m = typing.get(conversationId);
    const t = m?.get(userId);
    if (!t) return;
    clearTimeout(t.timer);
    m.delete(userId);
  }

  function onMessage({ conversationId, message, conversation }) {
    const existing = convs.find((c) => c._id === conversationId);
    if (!existing) { load(); return; }
    const mine = idOf(message?.sender) === me._id;
    const active = conversationId === getActiveId();
    const updated = {
      ...existing,
      lastMessagePreview: conversation?.lastMessagePreview ?? message?.body ?? existing.lastMessagePreview,
      lastMessageAt: conversation?.lastMessageAt || message?.createdAt || new Date().toISOString(),
      unreadCount: mine || active ? existing.unreadCount || 0 : (existing.unreadCount || 0) + 1,
    };
    clearTyping(conversationId, idOf(message?.sender));
    convs = [updated, ...convs.filter((c) => c._id !== conversationId)].sort(byRecent);
    render();
  }

  function setTyping({ conversationId, user, isTyping }) {
    if (!user || user._id === me._id || !convs.some((c) => c._id === conversationId)) return;
    clearTyping(conversationId, user._id);
    if (isTyping) {
      const m = typing.get(conversationId) || new Map();
      const timer = setTimeout(() => { clearTyping(conversationId, user._id); render(); }, TYPING_TTL_MS);
      m.set(user._id, { name: user.displayName || 'Someone', timer });
      typing.set(conversationId, m);
    }
    render();
  }

  function patch(id, fields) {
    convs = convs.map((c) => (c._id === id ? { ...c, ...fields } : c));
    render();
  }
  function upsert(conversation) {
    if (!conversation?._id) return;
    const prev = convs.find((c) => c._id === conversation._id);
    if (conversation.type === 'channel' || conversation.type === 'broadcast') return;
    convs = [{ ...(prev || {}), ...conversation }, ...convs.filter((c) => c._id !== conversation._id)].sort(byRecent);
    loaded = true;
    render();
  }
  function remove(id) { convs = convs.filter((c) => c._id !== id); render(); }
  function destroy() { typing.forEach((m) => m.forEach((t) => clearTimeout(t.timer))); typing.clear(); }

  return { el: root, load, render, onMessage, setTyping, patch, upsert, remove, destroy, find: (id) => convs.find((c) => c._id === id) };
}
