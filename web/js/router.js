// Hash router. Routes register a render(ctx) function; opts: { public, roles, feature, redirect }.
const routes = [];
export function route(pattern, render, opts = {}) { routes.push({ pattern, render, opts }); }
export function redirect(from, to) { routes.push({ pattern: from, render: null, opts: { redirect: to } }); }

function match(path) {
  for (const r of routes) {
    const keys = [];
    const rx = new RegExp('^' + r.pattern.replace(/:[^/]+/g, (m) => { keys.push(m.slice(1)); return '([^/]+)'; }) + '$');
    const m = path.match(rx);
    if (m) {
      const params = {};
      keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      return { ...r, params };
    }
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
