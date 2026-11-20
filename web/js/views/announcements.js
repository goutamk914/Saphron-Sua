// Announcement channels (Instagram broadcast-channel feel): channel rail + post feed.
import { el, icon, spinner, empty, errorBox, toast, pageHead, onUnmount, setUpdater, timeago } from '../ui.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { on } from '../realtime.js';
import { openChannelModal } from './channelModal.js';

const PAGE = 30;
const KIND_LABEL = { announcement: 'School', pta: 'PTA', class: 'Class' };
const POLICY_LABEL = { admins: 'Only admins can post here', managers: 'Only channel managers can post here', everyone: 'Everyone in this channel can post' };

function channelChip(c, active) {
  return el('a', { href: '#/announcements/' + c._id, class: 'chan' + (active ? ' active' : ''), 'aria-current': active ? 'page' : null }, [
    el('span', { class: 'chan__ring' + (c.unreadCount ? ' has-new' : '') }, el('span', { class: 'chan__av', 'aria-hidden': 'true', html: icon('megaphone', 20) })),
    el('span', { class: 'chan__main' }, [
      el('b', { class: 'chan__name', text: c.name || 'Channel' }),
      el('small', { class: 'chan__prev', text: c.lastMessagePreview || KIND_LABEL[c.channel?.kind] || 'Channel' }),
    ]),
    c.unreadCount ? el('span', { class: 'conv__count', text: String(c.unreadCount) }) : null,
  ]);
}

function postCard(p) {
  return el('article', { class: 'post', dataset: { id: p._id } }, [
    el('header', { class: 'post__head' }, [
      el('b', { text: p.sender?.displayName || 'Saphron Sua' }),
      p.sender?.role ? el('span', { class: 'chip chip--mute', text: p.sender.role }) : null,
      el('time', { class: 'helper', datetime: p.createdAt, text: timeago(p.createdAt) }),
    ]),
    el('div', { class: 'post__body', text: p.body }),
  ]);
}

export default function announcementsView({ params, profile }) {
  const canCreate = ['admin', 'teacher'].includes(profile.role);
  let channels = [];
  let activeId = params.id || null;
  let feed = null; // { id, channel, posts, hasMore }
  const rail = el('nav', { class: 'chan-rail', 'aria-label': 'Channels' }, spinner('Loading channels'));
  const pane = el('section', { class: 'chan-feed', 'aria-label': 'Posts' });

  const renderRail = () => rail.replaceChildren(...(channels.length ? channels.map((c) => channelChip(c, c._id === activeId)) : [empty('No channels yet', canCreate ? 'Create the first channel.' : 'Your school has not created any channels yet.')]));

  function composer(channel) {
    if (!channel.canPost) return el('div', { class: 'chan-readonly', role: 'note' }, [el('span', { 'aria-hidden': 'true', html: icon('lock', 14) }), el('span', { text: POLICY_LABEL[channel.channel?.postingPolicy] || 'Read-only channel' })]);
    const input = el('textarea', { class: 'textarea', rows: '2', 'aria-label': 'Write an announcement', placeholder: 'Share an update with this channel…' });
    const btn = el('button', { class: 'btn btn--primary' }, [el('span', { 'aria-hidden': 'true', html: icon('send', 15) }), 'Post']);
    btn.addEventListener('click', async () => {
      const body = input.value.trim();
      if (!body) return;
      btn.disabled = true;
      try {
        const { post } = await api.post(`/channels/${channel._id}/posts`, { body });
        input.value = '';
        addPost(post);
      } catch (e) { toast(e.message, 'err'); } finally { btn.disabled = false; }
    });
    return el('div', { class: 'chan-compose' }, [input, btn]);
  }

  function feedHead(channel) {
    const isAdmin = profile.role === 'admin';
    const canEdit = isAdmin || channel.createdBy === profile._id;
    return el('div', { class: 'chan-feed__head' }, [
      el('button', { class: 'iconbtn chan-back', 'aria-label': 'Back to channels', html: icon('back'), onclick: () => navigate('/announcements') }),
      el('div', { class: 'chan-feed__title' }, [
        el('h2', { text: channel.name }),
        el('small', { class: 'helper', text: [KIND_LABEL[channel.channel?.kind], channel.description].filter(Boolean).join(' · ') }),
      ]),
      canEdit ? el('button', { class: 'btn btn--ghost btn--sm', text: 'Edit', onclick: () => openChannelModal({ profile, channel, onSaved: (c) => { loadChannels(); if (c) openFeed(c._id, true); } }) }) : null,
      isAdmin ? el('button', { class: 'iconbtn', 'aria-label': 'Delete channel', html: icon('trash'), onclick: () => removeChannel(channel) }) : null,
    ]);
  }

  async function removeChannel(channel) {
    if (!window.confirm(`Delete "${channel.name}"? Its posts will be removed for everyone.`)) return;
    try { await api.del('/channels/' + channel._id); toast('Channel deleted'); navigate('/announcements'); loadChannels(); }
    catch (e) { toast(e.message, 'err'); }
  }

  function renderFeed() {
    const list = el('div', { class: 'chan-posts', role: 'feed', 'aria-live': 'polite' }, feed.posts.length ? feed.posts.map(postCard) : [empty('No posts yet', feed.channel.canPost ? 'Write the first update below.' : 'Updates will show up here.')]);
    const more = feed.hasMore ? el('button', { class: 'btn btn--ghost btn--sm chan-more', text: 'Load earlier posts', onclick: loadOlder }) : null;
    pane.replaceChildren(feedHead(feed.channel), el('div', { class: 'chan-feed__scroll' }, [more, list].filter(Boolean)), composer(feed.channel));
    const scroll = pane.querySelector('.chan-feed__scroll');
    scroll.scrollTop = scroll.scrollHeight;
  }

  const oldestFirst = (posts) => [...posts].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  function addPost(post) {
    if (!feed || feed.posts.some((p) => p._id === post._id)) return;
    feed = { ...feed, posts: [...feed.posts, post] };
    renderFeed();
  }

  async function openFeed(id, force) {
    if (!force && feed?.id === id) return;
    pane.replaceChildren(spinner('Loading posts'));
    try {
      const d = await api.get(`/channels/${id}/posts?limit=${PAGE}`);
      if (activeId !== id) return;
      feed = { id, channel: d.channel, posts: oldestFirst(d.posts || []), hasMore: Boolean(d.hasMore) };
      renderFeed();
      channels = channels.map((c) => (c._id === id ? { ...c, unreadCount: 0 } : c));
      renderRail();
    } catch (e) { pane.replaceChildren(errorBox(e.message)); }
  }

  async function loadOlder() {
    const before = feed?.posts[0]?.createdAt;
    if (!before) return;
    try {
      const d = await api.get(`/channels/${feed.id}/posts?before=${encodeURIComponent(before)}&limit=${PAGE}`);
      feed = { ...feed, posts: oldestFirst([...(d.posts || []), ...feed.posts]), hasMore: Boolean(d.hasMore) };
      renderFeed();
    } catch (e) { toast(e.message, 'err'); }
  }

  function apply() {
    root.classList.toggle('feed-open', Boolean(activeId));
    renderRail();
    const target = activeId || (window.matchMedia('(min-width: 821px)').matches ? channels[0]?._id : null);
    if (target) { activeId = target; renderRail(); openFeed(target); }
    else { feed = null; pane.replaceChildren(el('div', { class: 'thread__placeholder' }, empty('Pick a channel', 'Announcements from your school show up here.'))); }
  }

  async function loadChannels() {
    try {
      const d = await api.get('/channels');
      channels = d.channels || [];
      apply();
    } catch (e) { rail.replaceChildren(errorBox(e.message)); }
  }

  const newBtn = canCreate ? el('button', { class: 'btn btn--primary', onclick: () => openChannelModal({ profile, onSaved: (c) => { loadChannels(); if (c) navigate('/announcements/' + c._id); } }) }, [el('span', { 'aria-hidden': 'true', html: icon('plus', 16) }), 'New channel']) : null;
  const root = el('div', { class: 'chanpage' }, [pageHead('Announcements', 'News from your school, PTA and classes', newBtn ? [newBtn] : null), el('div', { class: 'chan-layout' }, [rail, pane])]);

  const offs = [
    on('message:new', ({ conversationId, message, conversation }) => {
      if (conversation?.type && conversation.type !== 'channel') return;
      if (feed?.id === conversationId && message) addPost(message);
      const known = channels.some((c) => c._id === conversationId);
      if (!known) return;
      channels = channels.map((c) => (c._id === conversationId ? { ...c, lastMessagePreview: conversation?.lastMessagePreview || message?.body, unreadCount: feed?.id === conversationId ? 0 : (c.unreadCount || 0) + 1 } : c));
      renderRail();
    }),
    on('conversation:new', ({ conversation }) => { if (conversation?.type === 'channel') loadChannels(); }),
    on('conversation:updated', ({ conversation }) => { if (conversation?.type === 'channel') loadChannels(); }),
  ];
  onUnmount(root, () => offs.forEach((off) => off()));
  setUpdater(root, (ctx) => { activeId = ctx.params.id || null; apply(); });
  loadChannels();
  return root;
}
