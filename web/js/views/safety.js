// Safety alerts (teachers/admins): flagged student messages with context and review actions.
import { el, avatar, spinner, empty, errorBox, toast, pageHead, tabs, timeago, onUnmount, setUpdater } from '../ui.js';
import { api, seg } from '../api.js';
import { navigate } from '../router.js';
import { on } from '../realtime.js';
import { refreshCounts } from '../notifier.js';

const STATUSES = [['open', 'Open'], ['escalated', 'Escalated'], ['reviewed', 'Reviewed'], ['dismissed', 'Dismissed'], ['', 'All']];
const SEVERITY_CLASS = { critical: 'chip--coral', high: 'chip--coral', medium: 'chip--gold', low: 'chip--mute' };
const ACTIONS = [['reviewed', 'Mark reviewed', 'btn--primary', 'check'], ['escalated', 'Escalate', 'btn--danger', 'flag'], ['dismissed', 'Dismiss', 'btn--ghost', 'x']];

const sevChip = (sev) => el('span', { class: 'chip ' + (SEVERITY_CLASS[sev] || 'chip--mute') + ' chip--sev', text: sev || 'low' });
const catChips = (cats = []) => el('div', { class: 'chips' }, cats.map((c) => el('span', { class: 'chip chip--outline', title: c.reason || '', text: c.label || c.id })));
const studentName = (a) => a.student?.displayName || 'Student';
const idOf = (x) => (x && typeof x === 'object' ? x._id : x);

function alertCard(a) {
  return el('a', { href: '#/safety/' + a._id, class: 'card alert-card sev-' + (a.severity || 'low') }, [
    el('div', { class: 'alert-card__top' }, [
      avatar(studentName(a), 36, a.student?.photoURL),
      el('div', { class: 'alert-card__who' }, [
        el('b', { text: studentName(a) }),
        el('small', { class: 'helper', text: [a.student?.gradeLevel ? 'Grade ' + a.student.gradeLevel : '', timeago(a.createdAt)].filter(Boolean).join(' · ') }),
      ]),
      sevChip(a.severity),
      a.status !== 'open' ? el('span', { class: 'chip chip--mute', text: a.status }) : null,
    ]),
    a.summary ? el('p', { class: 'alert-card__summary', text: a.summary }) : null,
    a.excerpt ? el('blockquote', { class: 'alert-excerpt', text: a.excerpt }) : null,
    catChips(a.categories),
  ]);
}

function contextList(context, alert) {
  const flaggedId = idOf(alert.message);
  if (!context?.length) return empty('No surrounding messages');
  return el('ol', { class: 'context-list' }, context.map((m) => el('li', { class: 'context-msg' + (m._id === flaggedId ? ' is-flagged' : '') }, [
    el('div', { class: 'context-msg__head' }, [el('b', { text: m.sender?.displayName || 'Someone' }), el('small', { class: 'helper', text: timeago(m.createdAt) }), m._id === flaggedId ? el('span', { class: 'chip chip--coral', text: 'flagged' }) : null]),
    el('div', { text: m.body }),
  ])));
}

function detailView(id, body, onDone) {
  body.replaceChildren(spinner('Loading alert'));
  api.get('/safety/alerts/' + seg(id)).then(({ alert, context }) => {
    const note = el('textarea', { class: 'textarea', rows: '3', placeholder: 'Add a note (what you did, who you contacted)…', 'aria-label': 'Review note', value: alert.note || '' });
    const act = async (status, btn) => {
      btn.disabled = true;
      try {
        await api.post('/safety/alerts/' + seg(id), { status, note: note.value.trim() || undefined });
        toast('Alert ' + status);
        refreshCounts(['safety', 'notifications']);
        onDone();
      } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
    };
    const buttons = ACTIONS.map(([status, label, cls, ic]) => {
      const b = el('button', { class: 'btn ' + cls }, [el('span', { 'aria-hidden': 'true', icon: [ic, 15] }), label]);
      b.addEventListener('click', () => act(status, b));
      return b;
    });
    body.replaceChildren(el('div', { class: 'safety-detail' }, [
      el('button', { class: 'btn btn--ghost btn--sm', onclick: () => navigate('/safety') }, [el('span', { 'aria-hidden': 'true', icon: ['back', 15] }), 'All alerts']),
      el('section', { class: 'card sev-' + (alert.severity || 'low') + ' alert-card' }, [
        el('div', { class: 'alert-card__top' }, [avatar(studentName(alert), 44, alert.student?.photoURL), el('div', { class: 'alert-card__who' }, [el('b', { text: studentName(alert) }), el('small', { class: 'helper', text: new Date(alert.createdAt).toLocaleString() })]), sevChip(alert.severity), el('span', { class: 'chip chip--mute', text: alert.status })]),
        alert.summary ? el('p', { class: 'alert-card__summary', text: alert.summary }) : null,
        alert.excerpt ? el('blockquote', { class: 'alert-excerpt', text: alert.excerpt }) : null,
        el('ul', { class: 'cat-reasons' }, (alert.categories || []).map((c) => el('li', {}, [sevChip(c.severity), el('b', { text: ' ' + (c.label || c.id) }), c.reason ? el('span', { class: 'helper', text: ' — ' + c.reason }) : null]))),
      ]),
      el('section', { class: 'card' }, [el('h3', { text: 'Conversation context' }), contextList(context, alert)]),
      el('section', { class: 'card' }, [el('h3', { text: 'Review' }), note, el('div', { class: 'row-actions' }, buttons), alert.reviewedBy ? el('small', { class: 'helper', text: 'Last reviewed by ' + (alert.reviewedBy.displayName || 'staff') }) : null]),
    ]));
  }).catch((e) => body.replaceChildren(errorBox(e.message)));
}

export default function safetyView({ params }) {
  let status = 'open';
  let activeId = params.id || null;
  const body = el('div');
  const filters = tabs(STATUSES, status, (v) => { status = v; loadList(); });

  function loadList() {
    body.replaceChildren(spinner('Loading alerts'));
    api.get('/safety/alerts' + (status ? '?status=' + encodeURIComponent(status) : '')).then(({ alerts = [] }) => {
      body.replaceChildren(alerts.length
        ? el('div', { class: 'alert-list', 'aria-live': 'polite' }, alerts.map(alertCard))
        : empty(status === 'open' ? 'All clear' : 'Nothing here', status === 'open' ? 'No open safety alerts right now.' : 'No alerts with this status.'));
    }).catch((e) => body.replaceChildren(errorBox(e.message)));
  }
  function apply() {
    filters.hidden = Boolean(activeId);
    if (activeId) detailView(activeId, body, () => navigate('/safety'));
    else loadList();
  }

  const root = el('div', {}, [
    pageHead('Safety', 'Student messages flagged by Saphron’s safety check. Messages were delivered; review and follow up.'),
    el('div', { class: 'safety-filters' }, filters),
    body,
  ]);
  const off = on('safety:alert', ({ alert } = {}) => {
    if (activeId || !alert) return;
    if (status === '' || status === (alert.status || 'open')) {
      const list = body.querySelector('.alert-list');
      if (list) list.prepend(alertCard(alert)); else loadList();
    }
  });
  onUnmount(root, off);
  setUpdater(root, (ctx) => { activeId = ctx.params.id || null; apply(); });
  apply();
  return root;
}
