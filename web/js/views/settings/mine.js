// "My settings": every role. Renders the /api/settings schema with Google-Admin style locks.
import { el, spinner, toast, errorBox } from '../../ui.js';
import { loadSettings, patchSettings } from '../../settingsStore.js';
import { enableDesktopNotifications, pushSupported } from '../../push.js';
import { dangerZoneCard } from './account.js';
import { controlFor, lockBadge, groupSchema, FALLBACK_SCHEMA, preserveFocus } from './controls.js';

const GROUP_HINTS = {
  Notifications: 'Choose what you get notified about.',
  Delivery: 'How notifications reach you.',
  'Quiet hours': 'Pause banners, sounds and pushes overnight.',
  Privacy: 'What others can see about you.',
  Appearance: 'How Saphron Sua looks on this device and others.',
};

function settingRow(def, st, onChange) {
  const lock = st.locks[def.key];
  const value = lock ? lock.value : st.values[def.key];
  return el('div', { class: 'setting-row' + (lock ? ' is-locked' : '') }, [
    el('div', { class: 'setting-row__label' }, [el('span', { text: def.label }), lock ? lockBadge(lock.by) : null]),
    el('div', { class: 'setting-row__ctl' }, controlFor(def, value, { disabled: Boolean(lock), onChange: (v) => onChange(def.key, v) })),
  ]);
}

function desktopCard() {
  const status = el('p', { class: 'helper', role: 'status' });
  const permission = pushSupported() ? Notification.permission : 'unsupported';
  status.textContent = {
    granted: 'Desktop notifications are allowed in this browser.',
    denied: 'Notifications are blocked. Allow them in your browser’s site settings.',
    unsupported: 'This browser does not support desktop notifications.',
  }[permission] || 'Get a notification on your computer even when this tab is in the background.';
  const btn = el('button', { class: 'btn btn--primary', disabled: permission === 'unsupported' }, [el('span', { 'aria-hidden': 'true', icon: ['bell', 15] }), 'Enable desktop notifications']);
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    const res = await enableDesktopNotifications();
    status.textContent = res.message;
    btn.disabled = false;
    toast(res.message, res.ok ? undefined : 'err');
  });
  return el('section', { class: 'card settings-card' }, [el('h3', { text: 'Desktop notifications' }), status, el('div', {}, btn)]);
}

export function mySettings(panel) {
  panel.replaceChildren(spinner('Loading settings'));
  let st = null;
  async function onChange(key, value) {
    try { st = await patchSettings({ [key]: value }); toast('Saved'); }
    catch (e) { toast(e.status === 403 ? 'That setting is managed for you.' : e.message, 'err'); }
    preserveFocus(panel, render);
  }
  function render() {
    const schema = st.schema.length ? st.schema : FALLBACK_SCHEMA;
    panel.replaceChildren(el('div', { class: 'settings-stack' }, [
      desktopCard(),
      ...groupSchema(schema).map(([group, defs]) => el('section', { class: 'card settings-card' }, [
        el('h3', { text: group }),
        GROUP_HINTS[group] ? el('p', { class: 'helper', text: GROUP_HINTS[group] }) : null,
        ...defs.map((d) => settingRow(d, st, onChange)),
      ])),
      dangerZoneCard(),
    ]));
  }
  loadSettings().then((s) => {
    st = s;
    render();
    if (!s.schema.length && !Object.keys(s.values).length) panel.prepend(errorBox('Settings could not be loaded from the server; showing defaults.'));
  }).catch((e) => panel.replaceChildren(errorBox(e.message)));
}
