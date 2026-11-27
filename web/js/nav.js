// Navigation items per role. `feature` ties a page to the disable-able feature keys in /api/settings.
// `member` is a general account (no organization): it never sees organization pages.
// `owner: true` items show only for the platform owner (profile.platformRole === 'owner').
export const ORG_ROLES = Object.freeze(['admin', 'parent', 'teacher', 'student']);
const ALL = ORG_ROLES;
const EVERYONE = [...ORG_ROLES, 'member'];
const STAFF_AND_PARENTS = ['admin', 'parent', 'teacher'];

export const NAV = Object.freeze([
  { to: '/', label: 'Home', ic: 'home', roles: EVERYONE },
  { to: '/messages', label: 'Messages', ic: 'chat', roles: EVERYONE, feature: 'messages', badgeKey: 'messages' },
  { to: '/contacts', label: 'Contacts', ic: 'userPlus', roles: ['member'] },
  { to: '/announcements', label: 'Announcements', ic: 'megaphone', roles: ALL, feature: 'announcements' },
  { to: '/family', label: 'Family', ic: 'heart', roles: ['parent'] },
  { to: '/safety', label: 'Safety', ic: 'shield', roles: ['teacher', 'admin'], badgeKey: 'safety' },
  { to: '/tickets', label: 'Tickets', ic: 'ticket', roles: STAFF_AND_PARENTS, feature: 'tickets' },
  { to: '/events', label: 'Events', ic: 'calendar', roles: ALL, feature: 'events' },
  { to: '/documents', label: 'Documents', ic: 'folder', roles: STAFF_AND_PARENTS, feature: 'documents' },
  { to: '/surveys', label: 'Surveys', ic: 'clipboard', roles: STAFF_AND_PARENTS, feature: 'surveys' },
  { to: '/rewards', label: 'Rewards', ic: 'award', roles: ALL, feature: 'rewards' },
  { to: '/users', label: 'People', ic: 'users', roles: ['admin'] },
  { to: '/parent-codes', label: 'Parent codes', ic: 'link', roles: ['teacher', 'admin'] },
  { to: '/platform', label: 'Platform', ic: 'building', roles: ['member'], owner: true },
  { to: '/settings', label: 'Settings', ic: 'settings', roles: EVERYONE },
  { to: '/notifications', label: 'Notifications', ic: 'bell', roles: EVERYONE, badgeKey: 'notifications' },
]);

/**
 * @param {{ role: string, platformRole?: string|null }} who
 * @param {string[]} disabled feature keys turned off for this user
 * @returns {Array<{to:string,label:string,ic:string,badgeKey?:string}>}
 */
export function navItemsFor(who, disabled = []) {
  const isOwner = who?.platformRole === 'owner';
  return NAV.filter((n) => n.roles.includes(who?.role) && (!n.owner || isOwner) && !(n.feature && disabled.includes(n.feature)));
}

/** The nav entry a path belongs to (e.g. /messages/abc → Messages). */
export function navRootFor(path) {
  const top = '/' + (path.split('?')[0].split('/')[1] || '');
  return NAV.find((n) => n.to === top) || null;
}
