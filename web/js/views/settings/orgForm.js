// Organization profile form (Settings → Organization and the setup wizard).
import { el, field } from '../../ui.js';

const TYPES = [['school', 'School'], ['district', 'District'], ['county', 'County office']];
const DOMAIN_RX = /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_RX = /^(https?:\/\/)?[^\s.]+\.[^\s]+$/i;

function timezoneControl(value) {
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const current = value || Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York';
  if (!zones.length) return el('input', { class: 'input', value: current, placeholder: 'America/New_York' });
  return el('select', { class: 'select' }, zones.map((z) => el('option', { value: z, text: z.replace(/_/g, ' '), selected: z === current })));
}

/**
 * @param {object|null} org
 * @returns {{ el: HTMLElement, values: () => object, validate: () => string|null }}
 */
export function orgForm(org) {
  const o = org || {};
  const f = {
    name: el('input', { class: 'input', value: o.name || '', placeholder: 'e.g. Maplewood Elementary', required: true, autocomplete: 'organization' }),
    type: el('select', { class: 'select' }, TYPES.map(([v, t]) => el('option', { value: v, text: t, selected: v === (o.type || 'school') }))),
    emailDomain: el('input', { class: 'input', value: o.emailDomain || '', placeholder: 'maplewood.k12.us' }),
    address: el('input', { class: 'input', value: o.address || '', placeholder: 'Street, city, state', autocomplete: 'street-address' }),
    phone: el('input', { class: 'input', type: 'tel', value: o.phone || '', placeholder: '(555) 123-4567', autocomplete: 'tel' }),
    website: el('input', { class: 'input', type: 'url', value: o.website || '', placeholder: 'https://maplewood.org' }),
    contactEmail: el('input', { class: 'input', type: 'email', value: o.contactEmail || '', placeholder: 'office@maplewood.org' }),
    timezone: timezoneControl(o.timezone),
  };
  const node = el('div', { class: 'form-grid' }, [
    field('Name', f.name), field('Type', f.type),
    field('Email domain', f.emailDomain, 'Used to warn about roster emails outside your domain.'), field('Timezone', f.timezone),
    field('Address', f.address), field('Phone', f.phone),
    field('Website', f.website), field('Contact email', f.contactEmail),
  ]);
  const values = () => Object.fromEntries(Object.entries(f).map(([k, input]) => [k, input.value.trim()]));
  function validate() {
    const v = values();
    if (!v.name) return 'Enter your organization’s name.';
    if (v.emailDomain && !DOMAIN_RX.test(v.emailDomain.replace(/^@/, ''))) return 'Email domain should look like school.org (no @).';
    if (v.contactEmail && !EMAIL_RX.test(v.contactEmail)) return 'Contact email does not look right.';
    if (v.website && !URL_RX.test(v.website)) return 'Website should look like https://school.org.';
    return null;
  }
  return { el: node, values: () => ({ ...values(), emailDomain: values().emailDomain.replace(/^@/, '').toLowerCase() }), validate };
}
