// People page tabs for admins: account deletion requests and the read-only audit log.
import { el, spinner, empty, errorBox, toast, timeago } from '../ui.js';
import { api, seg } from '../api.js';

const AUDIT_PAGE = 50;
const OBJECT_ID_RX = /^[0-9a-f]{24}$/;

/** Best-effort label for a person or record reference that may be populated or a bare id. */
function describe(ref) {
  if (ref == null || ref === '') return '—';
  if (typeof ref !== 'object') return String(ref);
  const name = ref.displayName || ref.name || ref.email || ref.label;
  if (name) return ref.email && ref.email !== name ? `${name} (${ref.email})` : name;
  const kind = ref.type || ref.model || ref.kind;
  const id = ref.id || ref._id;
  return [kind, id].filter(Boolean).join(' ') || '—';
}

// ---------- deletion requests ----------
function requestRow(r, reload) {
  const who = r.user || r.requester || {};
  const pending = !r.status || r.status === 'pending';
  const decide = async (action, btn) => {
    if (action === 'approve' && !window.confirm(`Delete the account of ${describe(who)}? This cannot be undone.`)) return;
    if (!OBJECT_ID_RX.test(String(r._id))) { toast('This request has an invalid id.', 'err'); return; }
    btn.disabled = true;
    try {
      await api.post('/admin/deletion-requests/' + seg(r._id), { action });
      toast(action === 'approve' ? 'Deletion approved' : 'Request denied');
      reload();
    } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
  };
  const actionBtn = (action, label, cls) => {
    const b = el('button', { class: 'btn btn--sm ' + cls, text: label });
    b.addEventListener('click', () => decide(action, b));
    return b;
  };
  return el('div', { class: 'row person-row' }, [
    el('div', { class: 'row__main' }, [
      el('b', { text: describe(who) }),
      el('small', { text: [who.role, r.createdAt ? 'requested ' + timeago(r.createdAt) : ''].filter(Boolean).join(' · ') }),
      r.reason ? el('div', { class: 'helper deletion-reason', text: 'Reason: ' + r.reason }) : null,
    ]),
    el('div', { class: 'person-row__actions' }, pending
      ? [actionBtn('deny', 'Deny', 'btn--ghost'), actionBtn('approve', 'Approve deletion', 'btn--danger')]
      : [el('span', { class: 'chip chip--mute', text: r.status + (r.decidedBy ? ' by ' + describe(r.decidedBy) : '') })]),
  ]);
}

export function deletionRequestsPanel(panel) {
  const load = () => {
    panel.replaceChildren(spinner('Loading deletion requests'));
    api.get('/admin/deletion-requests').then((d) => {
      const list = d?.requests || d?.deletionRequests || [];
      panel.replaceChildren(list.length
        ? el('div', { class: 'card card--pad0' }, el('div', { class: 'list list--pad' }, list.map((r) => requestRow(r, load))))
        : empty('No deletion requests', 'Requests people make from Settings → Danger zone show up here.'));
    }).catch((e) => panel.replaceChildren(errorBox(e.message)));
  };
  load();
}

// ---------- audit log ----------
function auditRow(e) {
  const at = e.at || e.createdAt;
  return el('tr', {}, [
    el('td', { text: describe(e.actor || e.actorEmail) }),
    el('td', {}, el('code', { text: String(e.action || '—') })),
    el('td', { text: describe(e.target || (e.targetType ? { type: e.targetType, id: e.targetId } : null)) }),
    el('td', {}, at ? el('time', { datetime: String(at), title: new Date(at).toLocaleString(), text: timeago(at) }) : '—'),
  ]);
}

export function auditLogPanel(panel) {
  let entries = [];
  let nextBefore = null;
  const body = el('tbody');
  const more = el('button', { class: 'btn btn--ghost btn--sm', text: 'Load older entries', hidden: true });
  const table = el('div', { class: 'card card--pad0 audit-wrap' }, el('table', { class: 'audit-table' }, [
    el('thead', {}, el('tr', {}, ['Actor', 'Action', 'Target', 'Time'].map((h) => el('th', { scope: 'col', text: h })))),
    body,
  ]));

  async function load(before) {
    const q = new URLSearchParams({ limit: String(AUDIT_PAGE) });
    if (before) q.set('before', before);
    const d = await api.get('/admin/audit?' + q.toString());
    const page = d?.entries || d?.events || d?.logs || [];
    entries = [...entries, ...page];
    const last = page[page.length - 1];
    nextBefore = d?.nextBefore || last?.at || last?.createdAt || null;
    const hasMore = d?.hasMore ?? page.length === AUDIT_PAGE;
    body.replaceChildren(...entries.map(auditRow));
    more.hidden = !hasMore || !nextBefore;
    return page;
  }
  more.addEventListener('click', async () => {
    more.disabled = true;
    try { await load(nextBefore); } catch (e) { toast(e.message, 'err'); }
    finally { more.disabled = false; }
  });

  panel.replaceChildren(spinner('Loading audit log'));
  load().then((page) => {
    panel.replaceChildren(page.length
      ? el('div', { class: 'settings-stack' }, [table, el('div', {}, more)])
      : empty('No audit entries yet', 'Administrative actions are recorded here.'));
  }).catch((e) => panel.replaceChildren(errorBox(e.message)));
}
