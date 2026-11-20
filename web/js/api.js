import { CONFIG } from './config.js';

let tokenGetter = async () => null;
export function setTokenGetter(fn) { tokenGetter = fn; }
/** Current bearer token (fresh Firebase ID token or demo token); null when signed out. */
export const getToken = () => tokenGetter();

async function req(method, path, body) {
  const token = await tokenGetter();
  const headers = {};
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
    throw err;
  }
  return data;
}

export const api = {
  get: (p) => req('GET', p),
  post: (p, b) => req('POST', p, b),
  patch: (p, b) => req('PATCH', p, b),
  put: (p, b) => req('PUT', p, b),
  del: (p) => req('DELETE', p),
  raw: async (p) => {
    const token = await tokenGetter();
    return fetch(CONFIG.API_BASE + '/api' + p, { headers: token ? { Authorization: 'Bearer ' + token } : {} });
  },
};
