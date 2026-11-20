// Admin → Policies: per role, lock settings to a value and disable pages/features.
import { el, spinner, toast, errorBox, tabs, switchEl } from '../../ui.js';
import { api } from '../../api.js';
import { getSettings } from '../../settingsStore.js';
import { lockRow, groupSchema, FALLBACK_SCHEMA, DISABLEABLE, preserveFocus } from './controls.js';

const ROLES = [['student', 'Students'], ['parent', 'Parents'], ['teacher', 'Teachers']];
const blank = () => ({ locked: {}, disabled: [] });

function featureSwitches(policy, onChange) {
  return el('section', { class: 'card settings-card' }, [
    el('h3', { text: 'Pages & features' }),
    el('p', { class: 'helper', text: 'Turned-off pages disappear from the navigation and their APIs return 403.' }),
    ...DISABLEABLE.map(([key, label]) => el('div', { class: 'setting-row' }, [
      el('span', { text: label }),
      switchEl({ checked: !policy.disabled.includes(key), label, onchange: (on) => onChange({
        ...policy,
        disabled: on ? policy.disabled.filter((k) => k !== key) : [...new Set([...policy.disabled, key])],
      }) }),
    ])),
  ]);
}

export function policiesPanel(panel) {
  panel.replaceChildren(spinner('Loading policies'));
  let policies = {};
  let role = 'student';
  const body = el('div');

  const current = () => ({ ...blank(), ...(policies[role] || {}) });
  function setPolicy(next) {
    policies = { ...policies, [role]: next };
    preserveFocus(body, renderRole);
  }
  async function save(btn) {
    btn.disabled = true;
    try { const d = await api.put('/admin/policies', { policies }); policies = d.policies || policies; toast('Policies saved'); renderRole(); }
    catch (e) { toast(e.message, 'err'); }
    finally { btn.disabled = false; }
  }
  function renderRole() {
    const p = current();
    const schema = getSettings().schema.length ? getSettings().schema : FALLBACK_SCHEMA;
    const saveBtn = el('button', { class: 'btn btn--primary', text: 'Save policies' });
    saveBtn.addEventListener('click', () => save(saveBtn));
    body.replaceChildren(el('div', { class: 'settings-stack' }, [
      featureSwitches(p, setPolicy),
      ...groupSchema(schema).map(([group, defs]) => el('section', { class: 'card settings-card' }, [
        el('h3', { text: group }),
        ...defs.map((d) => lockRow(d, p.locked, (locked) => setPolicy({ ...p, locked }))),
      ])),
      el('div', { class: 'row-actions row-actions--sticky' }, saveBtn),
    ]));
  }

  api.get('/admin/policies').then((d) => {
    policies = d.policies || {};
    panel.replaceChildren(
      el('p', { class: 'helper', text: 'Locked settings show “Managed by your school” and cannot be changed by that role. School locks override parent locks.' }),
      tabs(ROLES, role, (r) => { role = r; renderRole(); }),
      body,
    );
    renderRole();
  }).catch((e) => panel.replaceChildren(errorBox(e.message)));
}
