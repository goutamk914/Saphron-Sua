// "Have a parent code from your school?" form. Used on the waiting-for-approval screen
// (a valid code approves the account automatically) and in Family (link another child).
import { el } from '../ui.js';
import { api } from '../api.js';

const CODE_MAX = 20;

/**
 * @param {{ title?: string, hint?: string, onLinked: (result: { activated: boolean, child: { _id: string, displayName: string } }) => void }} opts
 */
export function parentCodeForm({ title = 'Have a parent code from your school?', hint, onLinked }) {
  const input = el('input', {
    class: 'input parent-code__input', type: 'text', placeholder: 'ABCD-EFGH-JKMN', maxlength: String(CODE_MAX),
    autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': 'Parent access code',
  });
  const status = el('p', { class: 'helper', role: 'status', 'aria-live': 'polite' });
  const button = el('button', { class: 'btn btn--primary btn--sm', type: 'submit', text: 'Use code' });
  let busy = false;

  async function submit(e) {
    e.preventDefault();
    const code = input.value.trim();
    if (!code || busy) return;
    busy = true;
    button.disabled = true;
    status.textContent = 'Checking your code…';
    try {
      const result = await api.post('/parent-codes/redeem', { code });
      status.textContent = `You're connected to ${result.child.displayName}.`;
      input.value = '';
      onLinked(result);
    } catch (err) {
      status.textContent = err.message;
    } finally {
      busy = false;
      button.disabled = false;
    }
  }

  return el('form', { class: 'parent-code', onsubmit: submit }, [
    el('b', { text: title }),
    el('p', { class: 'helper', text: hint || 'Schools hand out a one-time code for each student. Enter it to connect to your child right away.' }),
    el('div', { class: 'inline-form' }, [input, button]),
    status,
  ]);
}
