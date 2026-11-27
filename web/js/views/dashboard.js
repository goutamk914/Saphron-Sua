import { el, spinner, empty, toast } from '../ui.js';
import { api } from '../api.js';
import { refresh } from '../auth.js';
import { parentCodeForm } from './parentCodeForm.js';

const stat = (ic, tone, value, label, hint) => el('div', { class: 'card stat' }, [
  el('div', { class: 'stat__ico ' + (tone || ''), icon: [ic, 22] }),
  el('div', {}, [el('b', { text: String(value ?? 0) }), el('span', { text: label }), hint ? el('div', { class: 'helper', style: 'font-size:12px', text: hint }) : null]),
]);

const HONORIFIC = /^(mr|mrs|ms|mx|miss|dr|prof)\.?$/i;

/** "Ava Student" -> "Ava"; "Ms. Rivera" / "Prof. Ana Ruiz" -> title + last name (a title alone is not a name). */
export function greetingName(displayName) {
  const parts = String(displayName || '').trim().split(/\s+/);
  const [first = ''] = parts;
  return HONORIFIC.test(first) && parts.length > 1 ? `${first} ${parts.at(-1)}` : first;
}

const action = (to, ic, title, sub) => el('a', { href: '#' + to, class: 'action' }, [
  el('div', { class: 'action__ico', icon: [ic, 20] }),
  el('div', {}, [el('b', { text: title }), el('span', { text: sub })]),
]);

function eventsCard(events = []) {
  return el('div', { class: 'card' }, [
    el('h3', { style: 'font-size:16px;margin-bottom:12px', text: 'Upcoming events' }),
    events.length === 0 ? empty('Nothing scheduled', 'New events show up here.') :
      el('div', { class: 'list' }, events.map((e) => {
        const d = new Date(e.startsAt);
        return el('a', { href: '#/events', class: 'row' }, [
          el('div', { style: 'width:44px;height:44px;border-radius:12px;background:var(--card-2);display:grid;place-items:center;text-align:center;line-height:1' }, [
            el('div', { class: 'chip--gold', style: 'font-size:10px;font-weight:800;color:var(--gold)', text: d.toLocaleString('en', { month: 'short' }).toUpperCase() }),
            el('div', { style: 'font-weight:800', text: String(d.getDate()) }),
          ]),
          el('div', { class: 'row__main' }, [el('b', { text: e.title }), el('small', { text: d.toLocaleString('en', { weekday: 'short', hour: 'numeric', minute: '2-digit' }) + (e.location ? ' · ' + e.location : '') })]),
        ]);
      })),
  ]);
}

/** A stat card that links somewhere (e.g. contact requests → Contacts). */
const statLink = (to, ...args) => {
  const card = stat(...args);
  return el('a', { href: '#' + to, class: card.className + ' stat--link' }, [...card.childNodes]);
};

/** "Joining a school?" card: a member who redeems a parent code becomes that school's parent. */
function joinSchoolCard() {
  return el('div', { class: 'card join-school' }, [
    el('h3', { style: 'font-size:16px;margin-bottom:4px', text: 'Joining a school?' }),
    parentCodeForm({
      title: 'Enter your parent code',
      hint: 'If your child’s school gave you a one-time parent code, enter it to join the school and connect to your child.',
      // The account is now a parent of that school: reload the profile so the app switches over.
      onLinked: ({ child }) => {
        toast(`You're connected to ${child?.displayName || 'your child'}. Your account is now a parent account.`);
        refresh();
      },
    }),
  ]);
}

function memberDashboard(d, head) {
  const stats = [
    statLink('/contacts', 'userPlus', 'grape', d.contactRequests, 'Contact requests', d.contactRequests ? 'Waiting for your answer' : null),
    statLink('/messages', 'chat', 'blue', d.unreadMessages, 'Unread messages'),
    statLink('/notifications', 'bell', 'coral', d.unreadNotifications, 'Notifications'),
    statLink('/contacts', 'users', '', d.contacts, 'Contacts'),
  ];
  const actions = [
    action('/messages', 'chat', 'Message a contact', 'Chat with people you have added'),
    action('/contacts', 'userPlus', 'Add a contact', 'Send a request by email'),
    action('/notifications', 'bell', 'Notifications', "See what's new"),
    action('/settings', 'settings', 'Settings', 'Notifications, privacy and appearance'),
  ];
  if (d.platformRole === 'owner') actions.unshift(action('/platform', 'building', 'Platform console', 'People, organizations and reports'));
  const actionsCard = el('div', { class: 'card' }, [
    el('h3', { style: 'font-size:16px;margin-bottom:12px', text: 'Quick actions' }),
    el('div', { class: 'grid grid--2' }, actions),
  ]);
  // The platform owner cannot join a school, so it gets no parent-code card.
  const lower = d.platformRole === 'owner'
    ? el('div', { class: 'reveal d2' }, actionsCard)
    : el('div', { class: 'dash-split reveal d2' }, [actionsCard, joinSchoolCard()]);
  return [head, el('div', { class: 'grid grid--stats reveal d1', style: 'margin-bottom:16px' }, stats), lower];
}

export default function dashboardView({ profile }) {
  const root = el('div', {}, spinner('Loading your dashboard'));
  const first = greetingName(profile.displayName);

  api.get('/dashboard').then((d) => {
    const head = el('div', { class: 'page-head reveal' }, [
      el('div', {}, [
        el('span', { class: 'eyebrow', text: profile.role }),
        el('h1', { class: 'display', style: 'font-size:32px;margin-top:6px', text: (d.role === 'student' ? 'Hi, ' : 'Welcome, ') + (first || '') }),
        el('p', { text: role_subtitle(d.role) }),
      ]),
    ]);

    if (d.role === 'member') { root.replaceChildren(...memberDashboard(d, head)); return; }

    let stats, actions;
    if (d.role === 'admin') {
      stats = [
        stat('ticket', '', d.tickets?.open, 'Open tickets', (d.tickets?.inProgress || 0) + ' in progress'),
        stat('shield', 'coral', d.openSafetyAlerts ?? d.pendingModeration, 'Open safety alerts'),
        stat('users', 'grape', d.totalUsers, 'Active users'),
        stat('chat', 'blue', d.unreadMessages, 'Unread messages'),
      ];
      actions = [
        action('/tickets', 'ticket', 'Ticketing dashboard', 'Assign, prioritize, resolve'),
        action('/users', 'users', 'User management', 'Roles & permissions'),
        action('/surveys', 'clipboard', 'Survey builder', 'Create & analyze feedback'),
        action('/announcements', 'megaphone', 'Announcements', 'Post to the community'),
      ];
    } else if (d.role === 'teacher') {
      stats = [
        stat('shield', 'coral', d.openSafetyAlerts ?? d.pendingModeration, 'Open safety alerts'),
        stat('chat', 'blue', d.unreadMessages, 'Unread messages'),
        stat('clipboard', '', d.mySurveys, 'My surveys'),
        stat('ticket', 'grape', d.myOpenTickets, 'My open tickets'),
      ];
      actions = [
        action('/safety', 'shield', 'Safety alerts', 'Follow up on flagged messages'),
        action('/announcements', 'megaphone', 'Post to your class', 'Class channel announcement'),
        action('/events', 'calendar', 'Create an event', 'Field trips, meetings'),
        action('/documents', 'folder', 'Upload a document', 'Slips, newsletters'),
        action('/rewards', 'award', 'Award a badge', 'Recognize good behavior'),
        action('/surveys', 'clipboard', 'Build a survey', 'Post-lesson feedback'),
      ];
    } else if (d.role === 'parent') {
      stats = [
        stat('chat', 'blue', d.unreadMessages, 'Unread messages'),
        stat('ticket', '', d.myOpenTickets, 'My open tickets'),
        stat('award', 'grape', d.childRewardCount, 'Badges earned', 'by your children'),
        stat('bell', 'coral', d.unreadNotifications, 'Notifications'),
      ];
      actions = [
        action('/messages', 'chat', 'Message a teacher', 'Parent to teacher'),
        action('/documents', 'pen', 'Sign permission slips', 'Digital signature'),
        action('/tickets', 'ticket', 'Submit a ticket', 'IT, facilities, general'),
        action('/events', 'calendar', 'RSVP to events', 'PTA, field trips'),
      ];
    } else {
      stats = [
        stat('trophy', '', d.totalPoints, 'Star points'),
        stat('award', 'grape', (d.recentBadges || []).length, 'Badges earned'),
        stat('chat', 'blue', d.unreadMessages, 'Messages'),
        stat('bell', 'coral', d.unreadNotifications, 'Updates'),
      ];
      actions = [
        action('/messages', 'chat', 'Message my teacher', 'Ask a question'),
        action('/rewards', 'award', 'My badges', 'See what you earned'),
        action('/events', 'calendar', "What's happening", 'Fun events'),
        action('/notifications', 'bell', 'Updates', "See what's new"),
      ];
    }

    root.replaceChildren(
      head,
      el('div', { class: 'grid grid--stats reveal d1', style: 'margin-bottom:16px' }, stats),
      el('div', { class: 'dash-split reveal d2' }, [
        el('div', { class: 'card' }, [
          el('h3', { style: 'font-size:16px;margin-bottom:12px', text: 'Quick actions' }),
          el('div', { class: 'grid grid--2' }, actions),
        ]),
        eventsCard(d.upcomingEvents),
      ]),
    );
  }).catch((e) => root.replaceChildren(el('div', { class: 'error-box', text: e.message })));

  return root;
}

function role_subtitle(role) {
  return { admin: 'School-wide overview', teacher: 'Your classroom at a glance', parent: 'Your family at a glance', student: 'You have new things to see!', member: 'Your messages and contacts at a glance' }[role] || '';
}
