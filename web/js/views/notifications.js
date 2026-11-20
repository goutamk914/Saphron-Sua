// Notification inbox. Preferences live in Settings.
import { el, icon, spinner, empty, errorBox, timeago, toast, pageHead, onUnmount } from '../ui.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { on } from '../realtime.js';
import { refreshCounts } from '../notifier.js';

const TYPE_ICON = { message: 'chat', ticket: 'ticket', event: 'calendar', announcement: 'megaphone', survey: 'clipboard', reward: 'award', moderation: 'shield', safety: 'shield', document: 'folder' };

export default function notificationsView() {
  const panel = el('div', {}, spinner('Loading'));

  async function markRead(n) {
    try { await api.post('/notifications/' + n._id + '/read'); refreshCounts(['notifications']); }
    catch (e) { toast(e.message, 'err'); }
  }
  function row(n) {
    const open = async () => { if (!n.read) await markRead(n); if (n.link) navigate(n.link); else load(); };
    return el('div', { class: 'row notif' + (n.read ? '' : ' is-unread') }, [
      el('div', { class: 'notif__ico', 'aria-hidden': 'true', html: icon(TYPE_ICON[n.type] || 'bell', 16) }),
      el('button', { class: 'row__main notif__main', onclick: open }, [
        el('b', { text: n.title }),
        n.body ? el('small', { text: n.body }) : null,
        el('span', { class: 'helper notif__time', text: timeago(n.createdAt) }),
      ]),
      !n.read ? el('button', { class: 'iconbtn', 'aria-label': 'Mark as read', html: icon('check', 16), onclick: async () => { await markRead(n); load(); } }) : null,
    ]);
  }
  function load() {
    api.get('/notifications').then(({ notifications = [] }) => {
      panel.replaceChildren(notifications.length
        ? el('div', { class: 'card card--pad0' }, el('div', { class: 'list list--pad', 'aria-live': 'polite' }, notifications.map(row)))
        : empty("You're all caught up", 'New notifications show up here.'));
    }).catch((e) => panel.replaceChildren(errorBox(e.message)));
  }

  const markAll = el('button', { class: 'btn btn--ghost' }, [el('span', { 'aria-hidden': 'true', html: icon('check', 15) }), 'Mark all read']);
  markAll.addEventListener('click', async () => {
    try { await api.post('/notifications/read-all'); refreshCounts(['notifications']); load(); } catch (e) { toast(e.message, 'err'); }
  });
  const prefs = el('a', { href: '#/settings', class: 'btn btn--ghost' }, [el('span', { 'aria-hidden': 'true', html: icon('settings', 15) }), 'Notification settings']);
  const root = el('div', {}, [pageHead('Notifications', 'Everything that needs your attention', [prefs, markAll]), panel]);
  onUnmount(root, on('notification:new', () => load()));
  load();
  return root;
}
