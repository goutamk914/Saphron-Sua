// Allowed upload types: extension -> served content type, accepted declared MIME types,
// and a magic-byte check. Content type is ALWAYS taken from this table, never the client.
const ZIP = [0x50, 0x4b, 0x03, 0x04];
const startsWith = (buf, bytes, offset = 0) => buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const zipWith = (dir) => (buf) => startsWith(buf, ZIP) && buf.includes(Buffer.from(dir)) && buf.includes(Buffer.from('[Content_Types].xml'));
const TEXT_SNIFF_BYTES = 64 * 1024;

/** Plain text: no NUL bytes and valid UTF-8 in the first 64 KB. */
function isText(buf) {
  const head = buf.subarray(0, TEXT_SNIFF_BYTES);
  if (head.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head.length === buf.length ? head : head.subarray(0, head.length - 4));
    return true;
  } catch {
    return false;
  }
}

const OFFICE = 'application/vnd.openxmlformats-officedocument';

export const ALLOWED_TYPES = Object.freeze({
  pdf: { contentType: 'application/pdf', mimes: ['application/pdf'], sniff: (b) => startsWith(b, ascii('%PDF-')) },
  png: { contentType: 'image/png', mimes: ['image/png'], sniff: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  jpg: { contentType: 'image/jpeg', mimes: ['image/jpeg', 'image/pjpeg'], sniff: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  jpeg: { contentType: 'image/jpeg', mimes: ['image/jpeg', 'image/pjpeg'], sniff: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  webp: { contentType: 'image/webp', mimes: ['image/webp'], sniff: (b) => startsWith(b, ascii('RIFF')) && startsWith(b, ascii('WEBP'), 8) },
  gif: { contentType: 'image/gif', mimes: ['image/gif'], sniff: (b) => startsWith(b, ascii('GIF87a')) || startsWith(b, ascii('GIF89a')) },
  docx: { contentType: `${OFFICE}.wordprocessingml.document`, mimes: [`${OFFICE}.wordprocessingml.document`], sniff: zipWith('word/') },
  xlsx: { contentType: `${OFFICE}.spreadsheetml.sheet`, mimes: [`${OFFICE}.spreadsheetml.sheet`], sniff: zipWith('xl/') },
  pptx: { contentType: `${OFFICE}.presentationml.presentation`, mimes: [`${OFFICE}.presentationml.presentation`], sniff: zipWith('ppt/') },
  txt: { contentType: 'text/plain; charset=utf-8', mimes: ['text/plain'], sniff: isText },
  csv: { contentType: 'text/csv; charset=utf-8', mimes: ['text/csv', 'text/plain', 'application/vnd.ms-excel', 'application/csv'], sniff: isText },
});

/** Allowed type for a file name, or null. */
export function typeForName(name) {
  const m = /\.([a-z0-9]+)$/i.exec(String(name || ''));
  return m ? ALLOWED_TYPES[m[1].toLowerCase()] || null : null;
}

/** True when the bytes really are the type the extension claims. */
export const matchesMagic = (name, buf) => Boolean(typeForName(name)?.sniff(buf || Buffer.alloc(0)));

/** Safe download name: no path, no control/quote characters, max 150 chars. */
export function safeFileName(name) {
  const base = String(name || 'document').split(/[\\/]/).pop();
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  return base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '_').slice(-150) || 'document';
}
