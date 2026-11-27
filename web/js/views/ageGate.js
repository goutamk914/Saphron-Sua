// Date-of-birth check for a new general account. Shown in place of the app (by the sign-in
// page) until it is confirmed; nothing else loads first. The date is sent once and never stored.
import { el, field } from '../ui.js';
import { confirmAge } from '../auth.js';
import { signOutEverywhere } from '../signout.js';

const EARLIEST_DATE = '1900-01-01';
const todayIso = () => {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};

/**
 * @param {{ email?: string, displayName?: string }} who the signed-in account
 * @returns {HTMLElement} a login__card
 */
export function ageGateCard(who = {}) {
  const input = el('input', { class: 'input', type: 'date', min: EARLIEST_DATE, max: todayIso(), required: true, autocomplete: 'bday', 'aria-describedby': 'age-gate-note' });
  const status = el('div', { 'aria-live': 'polite' });
  const submit = el('button', { class: 'btn btn--gold btn--block', type: 'submit', text: 'Continue' });
  const signOut = el('button', { class: 'btn btn--ghost btn--block', type: 'button', text: 'Sign out', onclick: () => signOutEverywhere() });
  let busy = false;

  const showError = (message) => status.replaceChildren(el('div', { class: 'error-box', role: 'alert', text: message }));

  async function onSubmit(e) {
    e.preventDefault();
    if (busy) return;
    if (!input.value) { showError('Enter your date of birth.'); input.focus(); return; }
    busy = true;
    submit.disabled = true;
    status.replaceChildren();
    try {
      const result = await confirmAge(input.value);
      // Confirmed: auth state changes and the app takes over from here.
      if (result.confirmed) return;
      // The server removed the account: leave nothing signed in, then show its message on the sign-in page.
      await signOutEverywhere({ notice: result.message || 'We could not create an account for you.' });
    } catch (err) {
      showError(err.message);
      submit.disabled = false;
    } finally {
      busy = false;
    }
  }

  return el('div', { class: 'login__card age-gate' }, [
    el('h2', { class: 'display', style: 'font-size:28px', text: 'One more step' }),
    el('p', { class: 'helper', style: 'margin:8px 0 18px', text: `Welcome${who.email ? ', ' + who.email : ''}. Enter your date of birth to finish setting up your account.` }),
    el('form', { class: 'age-gate__form', onsubmit: onSubmit, novalidate: true }, [
      field('Date of birth', input),
      el('p', { class: 'helper', id: 'age-gate-note', text: 'We only keep a note that you confirmed it, never the date itself.' }),
      submit,
      signOut,
    ]),
    status,
  ]);
}
