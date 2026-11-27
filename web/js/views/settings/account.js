// Settings → danger zone: ask for this account to be deleted (POST /api/auth/me/deletion-request).
import { el, modal, toast } from '../../ui.js';
import { api } from '../../api.js';
import { navigate } from '../../router.js';
import { signOutEverywhere } from '../../signout.js';
import { getState } from '../../auth.js';

const REASON_MAX = 500;
// A general account (role "member") has no school: its requests go to the Saphron Sua team.
const isMember = () => getState().profile?.role === 'member';
const COPY = Object.freeze({
  school: {
    done: 'Your request was sent. Your school administrator will process this. You will now be signed out.',
    noEndpoint: 'Account deletion is handled by your school. Contact your school administrator to delete your account.',
    reviews: 'Your school administrator reviews deletion requests. Once approved, your account and the messages you sent are removed and cannot be recovered.',
    card: 'Ask your school to permanently delete your Saphron Sua account.',
  },
  member: {
    done: 'Your request was sent. The Saphron Sua team will process it. You will now be signed out.',
    noEndpoint: 'Account deletion is not available right now. Please try again later.',
    reviews: 'The Saphron Sua team reviews deletion requests. Once approved, your account and the messages you sent are removed and cannot be recovered.',
    card: 'Ask the Saphron Sua team to permanently delete your account.',
  },
});
const copy = () => (isMember() ? COPY.member : COPY.school);

async function signOutAndLeave() {
  await signOutEverywhere();
  navigate('/login');
}

function showDone(m) {
  const ok = el('button', { class: 'btn btn--primary', text: 'Sign out' });
  ok.addEventListener('click', () => m.close());
  m.box.querySelector('.modal__body').replaceChildren(el('p', { role: 'status', text: copy().done }));
  m.box.querySelector('.modal__foot')?.replaceChildren(ok);
  ok.focus();
}

function openDeletionModal() {
  let requested = false;
  const reason = el('textarea', { class: 'textarea', rows: '3', maxlength: String(REASON_MAX), 'aria-label': 'Reason (optional)', placeholder: 'Reason (optional)' });
  const status = el('div', { 'aria-live': 'polite' });
  const submit = el('button', { class: 'btn btn--danger', text: 'Request deletion' });
  const cancel = el('button', { class: 'btn btn--ghost', text: 'Cancel' });
  const m = modal({
    title: 'Delete my account',
    body: [
      el('p', { text: copy().reviews }),
      reason,
      status,
    ],
    footer: [cancel, submit],
    onClose: () => { if (requested) signOutAndLeave(); },
  });
  cancel.addEventListener('click', () => m.close());
  submit.addEventListener('click', async () => {
    submit.disabled = true;
    try {
      await api.post('/auth/me/deletion-request', { reason: reason.value.trim().slice(0, REASON_MAX) });
      requested = true;
      showDone(m);
    } catch (e) {
      const text = e.status === 404 ? copy().noEndpoint : e.message;
      status.replaceChildren(el('div', { class: 'error-box', role: 'alert', text }));
      if (e.status !== 404) toast(e.message, 'err');
      submit.disabled = e.status === 404;
    }
  });
}

/** Danger-zone card for "My settings". */
export function dangerZoneCard() {
  const btn = el('button', { class: 'btn btn--danger', icon: ['trash', 15], text: ' Delete my account' });
  btn.addEventListener('click', openDeletionModal);
  return el('section', { class: 'card settings-card danger-zone' }, [
    el('h3', { text: 'Danger zone' }),
    el('p', { class: 'helper', text: copy().card }),
    el('div', {}, btn),
  ]);
}
