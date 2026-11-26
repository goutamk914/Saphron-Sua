import { el, spinner, empty, modal, toast, errorBox } from '../ui.js';
import { api, seg } from '../api.js';

const PAGE = 50;
const LABEL = { permission_slip: 'Permission slip', newsletter: 'Newsletter', tardy_slip: 'Tardy slip', policy: 'Policy', form: 'Form', other: 'Document' };

export default function documentsView({ profile }) {
  const canUpload = profile.role === 'teacher' || profile.role === 'admin';
  const root = el('div', {});
  const grid = el('div', {}, spinner('Loading documents'));

  const isParent = profile.role === 'parent';
  const children = isParent ? (profile.children || []).filter((c) => c && typeof c === 'object' && c._id) : [];
  const canDelete = (d) => profile.role === 'admin' || String(d.uploadedBy?._id ?? d.uploadedBy) === String(profile._id);
  let documents = [];
  let hasMore = false;
  const moreBtn = el('button', { class: 'btn btn--ghost btn--sm', text: 'Load more', style: 'margin-top:12px', onclick: () => fetchPage(true) });

  async function fetchPage(append) {
    const last = append ? documents[documents.length - 1] : null;
    moreBtn.disabled = true;
    try {
      const d = await api.get('/documents?limit=' + PAGE + (last ? '&before=' + encodeURIComponent(last.createdAt) : ''));
      documents = append ? [...documents, ...(d.documents || [])] : (d.documents || []);
      hasMore = Boolean(d.hasMore);
      render();
    } catch (e) {
      if (append) toast(e.message, 'err'); else grid.replaceChildren(errorBox(e.message));
    } finally { moreBtn.disabled = false; }
  }
  const load = () => fetchPage(false);

  function signControls(d) {
    if (!d.requiresAcknowledgement) return [];
    const signed = d.acknowledgedByMe ? el('span', { class: 'chip chip--green', icon: ['check', 12], text: ' Signed' }) : null;
    // Only parents sign (for one of their children); a parent with several children may sign for each.
    const canSignMore = isParent && children.length > 0 && (!d.acknowledgedByMe || children.length > 1);
    const signBtn = canSignMore ? el('button', { class: 'btn btn--gold btn--sm', icon: ['pen', 14], text: d.acknowledgedByMe ? ' Sign for another child' : ' Sign', onclick: () => sign(d) }) : null;
    const count = !isParent ? el('span', { class: 'chip chip--mute', text: (d.acknowledgementCount || 0) + ' signed' }) : null;
    return [signed, signBtn, count];
  }

  function render() {
    if (!documents.length) { grid.replaceChildren(empty('No documents', 'Documents shared with your role appear here.')); return; }
    grid.replaceChildren(el('div', { class: 'grid grid--3' }, documents.map((d) => el('div', { class: 'card' }, [
      el('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start' }, [
        el('div', { style: 'width:42px;height:42px;border-radius:12px;background:var(--card-2);display:grid;place-items:center;color:var(--gold)', icon: ['folder', 20] }),
        el('span', { class: 'chip chip--gold', text: LABEL[d.docType] || 'Document' }),
      ]),
      el('b', { style: 'margin-top:10px;display:block', text: d.title }),
      d.description ? el('div', { class: 'helper', style: 'margin-top:4px', text: d.description }) : null,
      el('div', { style: 'display:flex;gap:8px;margin-top:12px;flex-wrap:wrap' }, [
        el('button', { class: 'btn btn--ghost btn--sm', icon: ['download', 14], text: ' Download', onclick: () => download(d) }),
        ...signControls(d),
        canDelete(d) ? el('button', { class: 'btn btn--ghost btn--sm', icon: ['trash', 14], text: ' Delete', 'aria-label': 'Delete ' + d.title, onclick: () => remove(d) }) : null,
      ]),
    ]))), ...(hasMore ? [moreBtn] : []));
  }

  async function remove(d) {
    if (!window.confirm(`Delete "${d.title}"? The file is removed for everyone and cannot be recovered.`)) return;
    try { await api.del('/documents/' + seg(d._id)); toast('Document deleted'); documents = documents.filter((x) => x._id !== d._id); render(); }
    catch (e) { toast(e.message, 'err'); }
  }

  const download = async (d) => { const res = await api.raw('/documents/' + seg(d._id) + '/download'); if (!res.ok) { const j = await res.json().catch(() => null); toast(j?.error || 'Could not download this document', 'err'); return; } const b = await res.blob(); const u = URL.createObjectURL(b); const a = document.createElement('a'); a.href = u; a.download = d.fileName; a.click(); URL.revokeObjectURL(u); };

  function sign(d) {
    const name = el('input', { class: 'input', placeholder: 'Type your full name' });
    const child = children.length > 1
      ? el('select', { class: 'select' }, [el('option', { value: '', text: 'Choose a child…' }), ...children.map((c) => el('option', { value: c._id, text: c.displayName }))])
      : null;
    const errorLine = el('div', { class: 'error-box', role: 'alert', hidden: true });
    const fail = (msg) => { errorLine.textContent = msg; errorLine.hidden = false; };
    const submit = async () => {
      const onBehalfOf = child ? child.value : children[0]?._id;
      if (!onBehalfOf) { fail('Choose which child you are signing for.'); return; }
      if (!name.value.trim()) { fail('Type your full name.'); return; }
      try { await api.post('/documents/' + seg(d._id) + '/acknowledge', { signedName: name.value.trim(), onBehalfOf }); m.close(); toast('Signed'); load(); }
      catch (e) { fail(e.status === 409 ? 'You have already signed this for that child.' : e.message); }
    };
    const forWhom = children.length === 1 ? el('p', { class: 'helper', text: 'Signing for ' + children[0].displayName + '.' }) : null;
    const m = modal({ title: 'Sign: ' + d.title, body: [
      el('p', { class: 'helper', text: 'By typing your name you acknowledge this document. A timestamped record is kept.' }),
      forWhom,
      child ? el('label', { class: 'field' }, [el('span', { class: 'helper', text: 'Signing for' }), child]) : null,
      el('label', { class: 'field' }, [el('span', { class: 'helper', text: 'Full name' }), name]),
      errorLine,
    ], footer: [el('button', { class: 'btn btn--ghost', text: 'Cancel', onclick: () => m.close() }), el('button', { class: 'btn btn--gold', text: 'Sign', onclick: submit })] });
  }

  function upload() {
    const title = el('input', { class: 'input' }); const desc = el('textarea', { class: 'textarea' });
    const type = el('select', { class: 'select' }, Object.entries(LABEL).map(([v, t]) => el('option', { value: v, text: t })));
    const file = el('input', { type: 'file' });
    const ack = el('input', { type: 'checkbox' });
    const roles = ['parent', 'teacher', 'student', 'admin']; const chosen = new Set();
    const roleRow = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, roles.map((r) => el('button', { class: 'chip chip--mute', text: r, onclick: (e) => { if (chosen.has(r)) { chosen.delete(r); e.target.className = 'chip chip--mute'; } else { chosen.add(r); e.target.className = 'chip chip--gold'; } } })));
    const m = modal({ title: 'Upload a document', body: [
      el('label', { class: 'field' }, [el('span', { class: 'helper', text: 'Title' }), title]),
      el('label', { class: 'field' }, [el('span', { class: 'helper', text: 'Description' }), desc]),
      el('label', { class: 'field' }, [el('span', { class: 'helper', text: 'Type' }), type]),
      el('div', {}, [el('div', { class: 'helper', style: 'margin-bottom:6px', text: 'Visible to (none = everyone)' }), roleRow]),
      el('label', { style: 'display:flex;gap:8px;align-items:center' }, [ack, el('span', { class: 'helper', text: 'Requires parent signature' })]),
      el('label', { class: 'field' }, [el('span', { class: 'helper', text: 'File' }), file]),
    ], footer: [el('button', { class: 'btn btn--ghost', text: 'Cancel', onclick: () => m.close() }), el('button', { class: 'btn btn--gold', text: 'Upload', onclick: async () => {
      if (!file.files[0] || !title.value) { toast('Title and file required', 'err'); return; }
      const fd = new FormData(); fd.append('file', file.files[0]); fd.append('title', title.value); fd.append('description', desc.value); fd.append('docType', type.value); fd.append('requiresAcknowledgement', String(ack.checked)); fd.append('visibleToRoles', JSON.stringify([...chosen]));
      try { await api.post('/documents', fd); m.close(); toast('Uploaded'); load(); } catch (e) { toast(e.message, 'err'); }
    } })] });
  }

  root.append(el('div', { class: 'page-head' }, [
    el('div', {}, [el('h1', { class: 'display', style: 'font-size:28px', text: 'Documents' }), el('p', { text: 'Permission slips, newsletters and policies' })]),
    canUpload ? el('button', { class: 'btn btn--gold', icon: ['plus', 16], text: ' Upload', onclick: upload }) : null,
  ]), grid);
  load();
  return root;
}
