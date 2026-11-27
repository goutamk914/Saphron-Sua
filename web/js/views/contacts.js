// Contacts (general accounts only): add by exact email, answer requests, message, remove,
// block and report. There is no directory: the add form never says whether an email exists.
import { el, avatar, spinner, empty, errorBox, toast, pageHead, timeago, onUnmount } from '../ui.js';
import { api, seg } from '../api.js';
import { navigate } from '../router.js';
import { on } from '../realtime.js';
import { askReason } from './reasonPrompt.js';

const EMAIL_MAX = 254;
const EMAIL_RX = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]+$/;
const REPORT_MIN = 3;
const REPORT_MAX = 500;

/** Runs a contact action with the button disabled; reloads the lists on success. */
async function act(btn, fn, done, reload) {
  btn.disabled = true;
  try {
    await fn();
    if (done) toast(done);
    reload();
  } catch (e) {
    toast(e.message, 'err');
    btn.disabled = false;
  }
}

function actionButton(label, cls, onclick, ic) {
  const btn = el('button', { class: 'btn btn--sm ' + cls, type: 'button', icon: ic ? [ic, 14] : null, text: ic ? ' ' + label : label });
  btn.addEventListener('click', () => onclick(btn));
  return btn;
}

function personRow(user, sub, actions) {
  const name = user?.displayName || 'Saphron Sua user';
  return el('div', { class: 'row person-row contact-row' }, [
    avatar(name, 40, user?.photoURL),
    el('div', { class: 'row__main' }, [el('b', { text: name }), sub ? el('small', { text: sub }) : null]),
    el('div', { class: 'person-row__actions' }, actions),
  ]);
}

// ---------- add by email ----------
function addForm(reload) {
  const input = el('input', { class: 'input', type: 'email', maxlength: String(EMAIL_MAX), placeholder: 'name@example.com', autocomplete: 'off', 'aria-label': 'Email address' });
  const button = el('button', { class: 'btn btn--primary btn--sm', type: 'submit', text: 'Send request' });
  const status = el('p', { class: 'helper contacts-add__status', role: 'status', 'aria-live': 'polite' });
  let busy = false;
  async function submit(e) {
    e.preventDefault();
    const email = input.value.trim().toLowerCase();
    if (busy) return;
    if (!EMAIL_RX.test(email)) { status.textContent = 'Enter a full email address.'; input.focus(); return; }
    busy = true;
    button.disabled = true;
    try {
      const { message } = await api.post('/contacts/requests', { email });
      // The same reply whether or not the address has an account; show it as-is.
      status.textContent = message || 'Request sent.';
      input.value = '';
      reload();
    } catch (err) {
      status.textContent = err.message;
    } finally {
      busy = false;
      button.disabled = false;
    }
  }
  return el('form', { class: 'card contacts-add', onsubmit: submit, novalidate: true }, [
    el('h3', { text: 'Add a contact' }),
    el('p', { class: 'helper', text: 'Enter the exact email address they use for Saphron Sua. You can chat once they accept.' }),
    el('div', { class: 'inline-form' }, [input, button]),
    status,
  ]);
}

// ---------- sections ----------
function section(title, rows, none) {
  return el('section', { class: 'contacts-section' }, [
    el('h3', { class: 'contacts-section__title', text: `${title}${rows.length ? ` (${rows.length})` : ''}` }),
    rows.length ? el('div', { class: 'card card--pad0' }, el('div', { class: 'list list--pad' }, rows)) : (none ? empty(none[0], none[1]) : null),
  ]);
}

function incomingRow(r, reload) {
  return personRow(r.user, 'Wants to add you · ' + timeago(r.requestedAt), [
    actionButton('Accept', 'btn--primary', (b) => act(b, () => api.post('/contacts/' + seg(r._id) + '/accept'), 'Contact added', reload), 'check'),
    actionButton('Decline', 'btn--ghost', (b) => act(b, () => api.post('/contacts/' + seg(r._id) + '/decline'), 'Request declined', reload)),
  ]);
}

async function startChat(btn, user) {
  btn.disabled = true;
  try {
    const { conversationId } = await api.post('/messages/conversations', { recipientId: user._id });
    navigate('/messages/' + conversationId);
  } catch (e) {
    toast(e.message, 'err');
    btn.disabled = false;
  }
}

function openReport(c, reload) {
  const name = c.user?.displayName || 'this person';
  const blockBox = el('input', { type: 'checkbox', checked: true });
  const m = askReason({
    title: 'Report ' + name,
    intro: 'Tell us what happened. The Saphron Sua team reviews every report.',
    confirmLabel: 'Send report',
    min: REPORT_MIN,
    max: REPORT_MAX,
    placeholder: 'What happened?',
    onSubmit: async (reason) => {
      await api.post('/contacts/' + seg(c._id) + '/report', { reason, block: blockBox.checked });
      toast(blockBox.checked ? 'Report sent and contact blocked' : 'Report sent');
      reload();
    },
  });
  // Relabel the shared reason field (it defaults to the audit-log wording) and add the block option.
  const label = m.box.querySelector('.field__label');
  if (label) label.textContent = 'What happened?';
  m.box.querySelector('.modal__body')?.insertBefore(
    el('label', { class: 'contacts-report__block' }, [blockBox, el('span', { text: 'Also block ' + name })]),
    m.box.querySelector('.modal__body .error-box'),
  );
}

function contactRow(c, reload) {
  const name = c.user?.displayName || 'this contact';
  const remove = (b) => {
    if (!window.confirm(`Remove ${name} from your contacts? You will need a new request to chat again.`)) return;
    act(b, () => api.del('/contacts/' + seg(c._id)), 'Contact removed', reload);
  };
  const block = (b) => {
    if (!window.confirm(`Block ${name}? You will stop seeing each other and they cannot send you requests.`)) return;
    act(b, () => api.post('/contacts/' + seg(c._id) + '/block'), 'Blocked', reload);
  };
  return personRow(c.user, c.since ? 'Contact since ' + new Date(c.since).toLocaleDateString() : null, [
    actionButton('Message', 'btn--primary', (b) => startChat(b, c.user), 'chat'),
    actionButton('Remove', 'btn--ghost', remove),
    actionButton('Block', 'btn--ghost', block),
    actionButton('Report', 'btn--danger', () => openReport(c, reload), 'flag'),
  ]);
}

function blockedRow(c, reload) {
  return personRow(c.user, c.blockedAt ? 'Blocked ' + timeago(c.blockedAt) : 'Blocked', [
    actionButton('Unblock', 'btn--ghost', (b) => act(b, () => api.del('/contacts/' + seg(c._id)), 'Unblocked', reload)),
  ]);
}

export default function contactsView() {
  const lists = el('div', { class: 'contacts-lists' }, spinner('Loading contacts'));

  async function load() {
    try {
      const { contacts = [], incoming = [], blocked = [] } = await api.get('/contacts');
      const sections = [
        incoming.length ? section('Requests', incoming.map((r) => incomingRow(r, load))) : null,
        section('Your contacts', contacts.map((c) => contactRow(c, load)), ['No contacts yet', 'Add someone by email above. They show up here once they accept.']),
        blocked.length ? section('Blocked', blocked.map((c) => blockedRow(c, load))) : null,
      ];
      lists.replaceChildren(...sections.filter(Boolean));
    } catch (e) {
      lists.replaceChildren(errorBox(e.message));
    }
  }

  const root = el('div', { class: 'contacts' }, [
    pageHead('Contacts', 'People you can message. Only people who accept your request can chat with you.'),
    addForm(load),
    lists,
  ]);
  // A request or acceptance arrives as a notification: refresh the lists.
  onUnmount(root, on('notification:new', () => load()));
  load();
  return root;
}
