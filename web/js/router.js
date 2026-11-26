// Hash router. Routes register a render(ctx) function; opts: { public, roles, feature, redirect }.
const routes = [];
export function route(pattern, render, opts = {}) { routes.push({ pattern, render, opts }); }
export function redirect(from, to) { routes.push({ pattern: from, render: null, opts: { redirect: to } }); }

// Route params end up in API paths, so only plain tokens are accepted. Params named `id` or
// `...Id` are Mongo ObjectIds. Anything else (e.g. "..%2F..%2Fnotifications") resolves to /404.
const TOKEN_RX = /^[A-Za-z0-9_-]{1,64}$/;
const OBJECT_ID_RX = /^[0-9a-f]{24}$/;
const isIdParam = (key) => key === 'id' || key.endsWith('Id');

function decodeParam(key, raw) {
  let value;
  try { value = decodeURIComponent(raw); } catch { return null; }
  const rx = isIdParam(key) ? OBJECT_ID_RX : TOKEN_RX;
  return rx.test(value) ? value : null;
}

function match(path) {
  for (const r of routes) {
    const keys = [];
    const rx = new RegExp('^' + r.pattern.replace(/:[^/]+/g, (m) => { keys.push(m.slice(1)); return '([^/]+)'; }) + '$');
    const m = path.match(rx);
    if (!m) continue;
    const params = {};
    const valid = keys.every((k, i) => {
      const value = decodeParam(k, m[i + 1]);
      if (value === null) return false;
      params[k] = value;
      return true;
    });
    return valid ? { ...r, params } : null;
  }
  return null;
}

let onNavigate = () => {};
export function setNavigateHandler(fn) { onNavigate = fn; }
export function navigate(path) { if (location.hash.slice(1) === path) resolve(); else location.hash = path; }
/** Path without the query string, e.g. "/settings". */
export function currentPath() { return (location.hash.slice(1) || '/').split('?')[0] || '/'; }
export function currentQuery() { return new URLSearchParams((location.hash.split('?')[1]) || ''); }

export function resolve() {
  const path = currentPath();
  const found = match(path) || match('/404');
  onNavigate(found, path);
}
window.addEventListener('hashchange', resolve);
