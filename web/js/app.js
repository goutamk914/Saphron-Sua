import { initTheme } from './theme.js';
import { initAuth, getState, subscribe } from './auth.js';
import { route, redirect, setNavigateHandler, resolve, navigate, currentQuery } from './router.js';
import { mountInShell, destroyShell, setShellCurrent } from './shell.js';
import { ensureSession, sessionReady, needsSetup, endSession } from './session.js';
import { isDisabled } from './settingsStore.js';
import { listenForWorkerNavigation } from './push.js';
import { el, spinner, empty, errorBox, runUnmount, getUpdater, toast } from './ui.js';
import { ORG_ROLES } from './nav.js';

import loginView from './views/login.js';
import dashboardView from './views/dashboard.js';
import messagesView from './views/messages/index.js';
import announcementsView from './views/announcements.js';
import familyView from './views/family.js';
import safetyView from './views/safety.js';
import ticketsView from './views/tickets.js';
import eventsView from './views/events.js';
import documentsView from './views/documents.js';
import surveysView from './views/surveys.js';
import rewardsView from './views/rewards.js';
import notificationsView from './views/notifications.js';
import usersView from './views/users.js';
import parentCodesView from './views/parentCodes.js';
import settingsView from './views/settings/index.js';
import setupView from './views/setup/index.js';
import contactsView from './views/contacts.js';
import platformView from './views/platform/index.js';

const STAFF = ['teacher', 'admin'];
const STAFF_AND_PARENTS = ['admin', 'parent', 'teacher'];
// Organization pages: a general account (role "member") is sent home from all of them.
const ORG = ORG_ROLES;
const ORG_ONLY_MESSAGE = 'That page is only available to school accounts.';

route('/login', loginView, { public: true });
route('/', dashboardView);
route('/messages', messagesView, { feature: 'messages' });
route('/messages/:id', messagesView, { feature: 'messages' });
route('/announcements', announcementsView, { roles: ORG, feature: 'announcements' });
route('/announcements/:id', announcementsView, { roles: ORG, feature: 'announcements' });
route('/family', familyView, { roles: ['parent'] });
route('/family/:childId', familyView, { roles: ['parent'] });
route('/safety', safetyView, { roles: STAFF });
route('/safety/:id', safetyView, { roles: STAFF });
redirect('/moderation', '/safety');
route('/tickets', ticketsView, { roles: STAFF_AND_PARENTS, feature: 'tickets' });
route('/events', eventsView, { roles: ORG, feature: 'events' });
route('/documents', documentsView, { roles: STAFF_AND_PARENTS, feature: 'documents' });
route('/surveys', surveysView, { roles: STAFF_AND_PARENTS, feature: 'surveys' });
route('/rewards', rewardsView, { roles: ORG, feature: 'rewards' });
route('/notifications', notificationsView);
route('/users', usersView, { roles: ['admin'] });
route('/parent-codes', parentCodesView, { roles: STAFF });
route('/settings', settingsView);
route('/setup', setupView, { roles: ['admin'] });
route('/contacts', contactsView, { roles: ['member'] });
route('/platform', platformView, { owner: true });
route('/platform/:tab', platformView, { owner: true });
route('/404', () => empty('Page not found', 'That page does not exist.'), { public: true });

const app = document.getElementById('app');
let last = { render: null, node: null };

function mountBare(node) {
  runUnmount(app);
  destroyShell();
  last = { render: null, node: null };
  app.replaceChildren(node);
}
const loadingScreen = () => el('div', { class: 'boot' }, spinner('Loading Saphron Sua'));
const blockedView = () => el('div', { class: 'blocked' }, empty('This page is turned off', 'Your school or parent has turned this feature off. Ask them if you think this is a mistake.'));

function startSessionThenResolve(profile) {
  mountBare(loadingScreen());
  ensureSession(profile).then(resolve).catch((e) => mountBare(el('div', { class: 'boot' }, errorBox('Could not start Saphron Sua: ' + e.message))));
}

/** Returns true when the guard handled the navigation (redirected or showed something else). */
function guard(found, path, profile) {
  if (path === '/login') { navigate('/'); return true; }
  if (!sessionReady(profile)) { startSessionThenResolve(profile); return true; }
  if (needsSetup() && path !== '/setup') { navigate('/setup'); return true; }
  if (found.opts?.owner && profile.platformRole !== 'owner') { navigate('/'); return true; }
  if (found.opts?.roles && !found.opts.roles.includes(profile.role)) {
    if (profile.role === 'member' && found.opts.roles.some((r) => ORG.includes(r))) toast(ORG_ONLY_MESSAGE);
    navigate('/');
    return true;
  }
  return false;
}

function renderRoute(found, path, profile) {
  const blocked = found.opts?.feature && isDisabled(found.opts.feature);
  const ctx = { params: found.params || {}, profile, path, query: currentQuery() };
  const update = !blocked && found.render === last.render && last.node?.isConnected ? getUpdater(last.node) : null;
  if (update) { update(ctx); setShellCurrent(path); return; }
  runUnmount(app);
  const node = blocked ? blockedView() : found.render(ctx);
  last = { render: blocked ? null : found.render, node };
  mountInShell(node, { profile, path });
}

setNavigateHandler((found, path) => {
  const { loading, profile } = getState();
  if (loading) { mountBare(loadingScreen()); return; }
  if (found?.opts?.redirect) { navigate(found.opts.redirect); return; }
  if (!profile) {
    endSession();
    if (!found?.opts?.public) { navigate('/login'); return; }
    mountBare(found.render({ params: found.params || {}, profile: null, path }));
    return;
  }
  if (!found) { navigate('/404'); return; }
  if (guard(found, path, profile)) return;
  renderRoute(found, path, profile);
});

// Re-resolve whenever auth state changes (login/logout/profile load).
let lastKey = '';
subscribe((st) => {
  const key = `${st.loading}|${st.profile?._id || ''}|${st.profile?.role || ''}|${st.profile?.platformRole || ''}|${st.ageCheck ? 'age' : ''}|${st.pending ? 'pending' : ''}|${st.error || ''}`;
  if (key !== lastKey) { lastKey = key; resolve(); }
});

initTheme();
listenForWorkerNavigation(navigate);
initAuth();
resolve();
