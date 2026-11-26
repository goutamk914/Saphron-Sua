// Shared "why are you doing this?" input for audited admin actions (reasons are stored in the audit log).
import { el, modal, field } from '../ui.js';

export const REASON_MAX = 200;

/** A required reason textarea with a live length check. Returns { el, input, value(), isValid() }. */
export function reasonField({ label = 'Reason (recorded in the audit log)', min = 1, max = REASON_MAX, placeholder = 'Why is this change needed?' } = {}) {
  const input = el('textarea', { class: 'textarea', rows: '2', maxlength: String(max), placeholder, required: true, 'aria-required': 'true' });
  const hint = min > 1 ? `At least ${min} characters.` : 'Required.';
  const value = () => input.value.trim();
  return { el: field(label, input, hint), input, value, isValid: () => value().length >= min && value().length <= max };
}

/**
 * Modal that asks for a reason before an audited action. `onSubmit(reason)` runs the action;
 * if it throws, the message is shown in the modal and it stays open.
 */
export function askReason({ title, intro, confirmLabel = 'Continue', min = 1, max = REASON_MAX, placeholder, onSubmit, onCancel }) {
  const reason = reasonField({ min, max, ...(placeholder ? { placeholder } : {}) });
  const errorLine = el('div', { class: 'error-box', role: 'alert', hidden: true });
  const submit = el('button', { class: 'btn btn--primary', text: confirmLabel });
  let isDone = false;
  const m = modal({
    title,
    body: [intro ? el('p', { class: 'helper', text: intro }) : null, reason.el, errorLine],
    footer: [el('button', { class: 'btn btn--ghost', text: 'Cancel', onclick: () => m.close() }), submit],
    onClose: () => { if (!isDone && onCancel) onCancel(); },
  });
  const showError = (msg) => { errorLine.textContent = msg; errorLine.hidden = false; };
  submit.addEventListener('click', async () => {
    if (!reason.isValid()) { showError(min > 1 ? `Please enter a reason of at least ${min} characters.` : 'Please enter a reason.'); reason.input.focus(); return; }
    submit.disabled = true;
    try {
      await onSubmit(reason.value());
      isDone = true;
      m.close();
    } catch (e) {
      showError(e.message);
      submit.disabled = false;
    }
  });
  return m;
}
