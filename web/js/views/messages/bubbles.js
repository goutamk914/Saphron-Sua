// Chat bubble, typing-indicator and receipt nodes for the thread view.
import { el, icon } from '../../ui.js';
import { typingLabel } from './list.js';

export const senderId = (m) => (m?.sender && typeof m.sender === 'object' ? m.sender._id : m?.sender);

function timeLabel(d) {
  const date = new Date(d);
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function metaFor(entry, onRetry) {
  if (entry.status === 'pending') return el('div', { class: 'bubble__meta' }, 'Sending…');
  if (entry.status === 'failed') {
    return el('div', { class: 'bubble__meta bubble__meta--failed' }, [
      el('span', { text: 'Not sent · ' }),
      el('button', { class: 'linkbtn', text: 'Retry', onclick: () => onRetry(entry) }),
    ]);
  }
  return el('div', { class: 'bubble__meta' }, timeLabel(entry.msg.createdAt));
}

/**
 * @param {{ msg: object, status: 'sent'|'pending'|'failed' }} entry
 * @param {{ me: object, showName: boolean, onRetry: Function, selfLabel?: string }} opts
 */
export function messageNode(entry, { me, showName, onRetry, selfLabel = 'You' }) {
  const m = entry.msg;
  if (m.kind === 'system') return el('div', { class: 'bubble-system', role: 'note', text: m.body });
  const mine = senderId(m) === me._id;
  const node = el('div', { class: 'bubble-wrap ' + (mine ? 'me' : 'them') + (entry.status !== 'sent' ? ' is-' + entry.status : '') }, [
    !mine && showName ? el('div', { class: 'bubble-name', text: m.sender?.displayName || 'Someone' }) : null,
    el('div', { class: 'bubble ' + (mine ? 'me' : 'them') }, [
      showName && !mine ? null : el('span', { class: 'sr-only', text: (mine ? selfLabel : m.sender?.displayName || 'Someone') + ': ' }),
      m.body,
    ]),
    metaFor(entry, onRetry),
  ]);
  if (m._id) node.dataset.id = m._id;
  if (m.clientId) node.dataset.clientId = m.clientId;
  return node;
}

/** Snapchat-style typing bubble: three bouncing dots, plus "<Name> is typing" in groups. */
export function typingNode(names, isGroup) {
  if (!names.length) return null;
  return el('div', { class: 'typing', 'aria-live': 'polite' }, [
    isGroup ? el('div', { class: 'typing__label', text: typingLabel(names, true) }) : el('span', { class: 'sr-only', text: names[0] + ' is typing' }),
    el('div', { class: 'typing__bubble', 'aria-hidden': 'true' }, [el('i'), el('i'), el('i')]),
  ]);
}

export const seenNode = (text) => el('div', { class: 'receipt', text });

export function studentNote() {
  return el('div', { class: 'transparency-note' }, [
    el('span', { 'aria-hidden': 'true', html: icon('shield', 13) }),
    el('span', { text: 'Teachers get alerted about unsafe messages, and your parent/guardian can view your chats.' }),
  ]);
}
