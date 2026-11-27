import { CONFIG } from './config.js';

let tokenGetter = async () => null;
export function setTokenGetter(fn) { tokenGetter = fn; }
/** Current bearer token (fresh Firebase ID token or demo token); null when signed out. */
export const getToken = () => tokenGetter();

// Called with the error payload when the server says the account must confirm its age first
// (403 { needsAgeCheck: true }), so the auth layer can show the age gate instead of the page.
let ageCheckHandler = () => {};
export function setAgeCheckHandler(fn) { ageCheckHandler = fn; }

/** Encode one value for use as a single API path segment (ids from routes or payloads). */
export const seg = (value) => encodeURIComponent(String(value ?? ''));

// "." / ".." segments (also percent-encoded: URL parsing treats %2e%2e as "..") or backslashes
// would let a crafted id walk to a different API endpoint. encodeURIComponent leaves dots alone.
const DOT_SEGMENT_RX = /(^|\/)(\.|%2e){1,2}(\/|$)|\\|%5c/i;
function assertSafePath(path) {
  const pathname = String(path).split('?')[0];
  if (!pathname.startsWith('/') || DOT_SEGMENT_RX.test(pathname)) throw new Error('Invalid request path.');
}

async function req(method, path, body, extraHeaders = {}) {
  assertSafePath(path);
  const token = await tokenGetter();
  const headers = { ...extraHeaders };
  if (token) headers.Authorization = 'Bearer ' + token;
  let payload = body;
  if (body && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try {
    res = await fetch(CONFIG.API_BASE + '/api' + path, { method, headers, body: payload });
  } catch {
    throw new Error('Could not reach Saphron Sua. Check your connection and try again.');
  }
  const isJson = (res.headers.get('content-type') || '').includes('application/json');
  const data = isJson ? await res.json().catch(() => null) : await res.blob();
  if (!res.ok) {
    const err = new Error((isJson && data && data.error) || ('Request failed (' + res.status + ')'));
    err.status = res.status;
    // Structured extras from the server (e.g. reasonRequired, holdUntil).
    err.data = isJson && data && typeof data === 'object' ? data : {};
    if (res.status === 403 && err.data.needsAgeCheck === true) ageCheckHandler(err.data);
    throw err;
  }
  return data;
}

export const api = {
  get: (p, headers) => req('GET', p, undefined, headers),
  post: (p, b) => req('POST', p, b),
  patch: (p, b) => req('PATCH', p, b),
  put: (p, b) => req('PUT', p, b),
  del: (p, b) => req('DELETE', p, b),
  raw: async (p) => {
    assertSafePath(p);
    const token = await tokenGetter();
    return fetch(CONFIG.API_BASE + '/api' + p, { headers: token ? { Authorization: 'Bearer ' + token } : {} });
  },
};
