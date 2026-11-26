// Safety rails for `npm run seed -- --fresh` (pure; exported for tests).
export const OVERRIDE_FLAG = '--i-understand-this-deletes-production';
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];

/** Host(s) of a Mongo URI without credentials. */
export function uriHosts(uri) {
  const m = /^mongodb(?:\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)/i.exec(String(uri || ''));
  return m ? m[1].split(',').map((h) => h.replace(/:\d+$/, '').toLowerCase()) : [];
}

export const isLocalUri = (uri) => {
  const hosts = uriHosts(uri);
  return hosts.length > 0 && !/^mongodb\+srv:/i.test(String(uri)) && hosts.every((h) => LOCAL_HOSTS.includes(h));
};

/**
 * Why a destructive --fresh wipe must not run, or null when it may.
 * @param {{ nodeEnv: string, uri: string, argv: string[] }} p
 */
export function freshWipeProblem({ nodeEnv, uri, argv }) {
  if (argv.includes(OVERRIDE_FLAG)) return null;
  if (nodeEnv === 'production') return `NODE_ENV=production. Refusing to wipe. Pass ${OVERRIDE_FLAG} only if you really mean it.`;
  if (!isLocalUri(uri)) return `MONGODB_URI points at a non-local host (${uriHosts(uri).join(', ') || 'unknown'}). Refusing to wipe. Pass ${OVERRIDE_FLAG} only if you really mean it.`;
  return null;
}

/** Owner admin for the seed: first BOOTSTRAP_ADMIN_EMAILS entry (never a hard-coded address). */
export function seedOwner(bootstrapEmails, name) {
  const email = (bootstrapEmails || [])[0];
  if (!email) return null;
  return { email, displayName: name || email.split('@')[0] };
}
