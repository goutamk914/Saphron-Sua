// Navigation items per role. `feature` ties a page to the disable-able feature keys in /api/settings.
const ALL = ['admin', 'parent', 'teacher', 'student'];
const STAFF_AND_PARENTS = ['admin', 'parent', 'teacher'];

export const NAV = Object.freeze([
  { to: '/', label: 'Home', ic: 'home', roles: ALL },
  { to: '/messages', label: 'Messages', ic: 'chat', roles: ALL, feature: 'messages', badgeKey: 'messages' },
  { to: '/announcements', label: 'Announcements', ic: 'megaphone', roles: ALL, feature: 'announcements' },
  { to: '/family', label: 'Family', ic: 'heart', roles: ['parent'] },
  { to: '/safety', label: 'Safety', ic: 'shield', roles: ['teacher', 'admin'], badgeKey: 'safety' },
  { to: '/tickets', label: 'Tickets', ic: 'ticket', roles: STAFF_AND_PARENTS, feature: 'tickets' },
  { to: '/events', label: 'Events', ic: 'calendar', roles: ALL, feature: 'events' },
  { to: '/documents', label: 'Documents', ic: 'folder', roles: STAFF_AND_PARENTS, feature: 'documents' },
  { to: '/surveys', label: 'Surveys', ic: 'clipboard', roles: STAFF_AND_PARENTS, feature: 'surveys' },
  { to: '/rewards', label: 'Rewards', ic: 'award', roles: ALL, feature: 'rewards' },
  { to: '/users', label: 'People', ic: 'users', roles: ['admin'] },
  { to: '/settings', label: 'Settings', ic: 'settings', roles: ALL },
  { to: '/notifications', label: 'Notifications', ic: 'bell', roles: ALL, badgeKey: 'notifications' },
]);

/** @returns {Array<{to:string,label:string,ic:string,badgeKey?:string}>} */
export function navItemsFor(role, disabled = []) {
  return NAV.filter((n) => n.roles.includes(role) && !(n.feature && disabled.includes(n.feature)));
}

/** The nav entry a path belongs to (e.g. /messages/abc → Messages). */
export function navRootFor(path) {
  const top = '/' + (path.split('?')[0].split('/')[1] || '');
  return NAV.find((n) => n.to === top) || null;
}
