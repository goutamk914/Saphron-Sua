// Settings page: My settings for everyone; Organization and Policies tabs for admins.
import { el, icon, spinner, toast, errorBox, pageHead, tabs } from '../../ui.js';
import { api } from '../../api.js';
import { mySettings } from './mine.js';
import { policiesPanel } from './policies.js';
import { orgForm } from './orgForm.js';

function organizationPanel(panel) {
  panel.replaceChildren(spinner('Loading organization'));
  api.get('/admin/school').then(({ org }) => {
    const form = orgForm(org);
    const save = el('button', { class: 'btn btn--primary', text: org ? 'Save changes' : 'Create organization' });
    save.addEventListener('click', async () => {
      const problem = form.validate();
      if (problem) { toast(problem, 'err'); return; }
      save.disabled = true;
      try { await api.post('/admin/school', form.values()); toast('Organization saved'); }
      catch (e) { toast(e.message, 'err'); }
      finally { save.disabled = false; }
    });
    panel.replaceChildren(el('div', { class: 'settings-stack' }, [
      el('section', { class: 'card settings-card' }, [el('h3', { text: 'Organization' }), form.el, el('div', { class: 'row-actions' }, save)]),
      el('section', { class: 'card settings-card' }, [
        el('h3', { text: 'Setup' }),
        el('p', { class: 'helper', text: 'Re-run the setup wizard to add classrooms, import a roster or create channels.' }),
        el('div', { class: 'row-actions row-actions--start' }, [
          el('a', { href: '#/setup', class: 'btn btn--ghost' }, [el('span', { 'aria-hidden': 'true', html: icon('building', 15) }), 'Open setup wizard']),
          el('a', { href: '#/users', class: 'btn btn--ghost' }, [el('span', { 'aria-hidden': 'true', html: icon('users', 15) }), 'Manage people']),
        ]),
      ]),
    ]));
  }).catch((e) => panel.replaceChildren(errorBox(e.message)));
}

const PANELS = { mine: mySettings, org: organizationPanel, policies: policiesPanel };

export default function settingsView({ profile, query }) {
  const isAdmin = profile.role === 'admin';
  const items = isAdmin ? [['mine', 'My settings'], ['org', 'Organization'], ['policies', 'Policies']] : [['mine', 'My settings']];
  const initial = items.some(([k]) => k === query?.get('tab')) ? query.get('tab') : 'mine';
  const panel = el('div', { class: 'settings-panel' });
  const show = (key) => PANELS[key](panel);
  const root = el('div', {}, [
    pageHead('Settings', isAdmin ? 'Your preferences, your organization and school-wide policies' : 'Notifications, privacy and appearance'),
    items.length > 1 ? tabs(items, initial, show) : null,
    panel,
  ]);
  show(initial);
  return root;
}
