// Platform console (platform owner only): people, organizations, reports and deletion requests
// across every organization and the general accounts. Profiles and moderation only: the API
// has no message endpoints, so the console never shows message text.
import { el, spinner, errorBox, pageHead, setUpdater } from '../../ui.js';
import { api } from '../../api.js';
import { navigate } from '../../router.js';
import { peoplePanel } from './people.js';
import { orgsPanel } from './orgs.js';
import { reportsPanel } from './reports.js';
import { deletionsPanel } from './deletions.js';

const TABS = [['people', 'People'], ['orgs', 'Organizations'], ['reports', 'Reports'], ['deletions', 'Deletion requests']];
const DEFAULT_TAB = 'people';
const tabOf = (raw) => (TABS.some(([k]) => k === raw) ? raw : DEFAULT_TAB);

function tabBar(onSelect) {
  const bar = el('div', { class: 'tabs section-tabs', role: 'tablist', 'aria-label': 'Platform console sections' });
  const buttons = TABS.map(([key, label]) => el('button', { class: 'tab', role: 'tab', type: 'button', text: label, dataset: { key }, onclick: () => onSelect(key) }));
  bar.append(...buttons);
  const setActive = (key) => buttons.forEach((b) => {
    const isActive = b.dataset.key === key;
    b.classList.toggle('active', isActive);
    b.setAttribute('aria-selected', String(isActive));
  });
  return { el: bar, setActive };
}

export default function platformView({ params }) {
  const panel = el('div', { class: 'platform-panel', role: 'tabpanel' });
  // Org names feed the People filter and the Organizations tab; loaded once per visit.
  let orgData = null;
  const loadOrgs = async () => {
    if (!orgData) orgData = await api.get('/platform/orgs');
    return orgData;
  };
  let peopleOrg = '';
  let seq = 0;

  async function show(key) {
    const mySeq = ++seq;
    bar.setActive(key);
    panel.replaceChildren(spinner('Loading'));
    try {
      if (key === 'people') {
        const data = await loadOrgs().catch(() => ({ orgs: [] }));
        if (mySeq !== seq) return;
        peoplePanel(panel, { orgs: data.orgs || [], initialOrg: peopleOrg });
        peopleOrg = '';
      } else if (key === 'orgs') {
        orgData = null; // counts change as people join: always show fresh numbers here
        const data = await loadOrgs();
        if (mySeq !== seq) return;
        orgsPanel(panel, data, (org) => { peopleOrg = org; navigate('/platform/people'); });
      } else if (key === 'reports') {
        reportsPanel(panel);
      } else {
        deletionsPanel(panel);
      }
    } catch (e) {
      if (mySeq === seq) panel.replaceChildren(errorBox(e.message));
    }
  }

  const bar = tabBar((key) => navigate('/platform/' + key));
  const root = el('div', { class: 'platform' }, [
    pageHead('Platform console', 'Every account in every organization, plus general accounts. Profiles only: message text is never shown.'),
    bar.el,
    panel,
  ]);
  // Switching tabs changes the route; update in place instead of rebuilding the page.
  setUpdater(root, (ctx) => show(tabOf(ctx.params.tab)));
  show(tabOf(params.tab));
  return root;
}
