// Fire-and-forget work (safety scans, emails) that must never fail a request.
// Tests call drainBackgroundTasks() to wait for everything queued so far.
const pending = new Set();

export function runInBackground(label, fn) {
  const task = Promise.resolve()
    .then(fn)
    .catch((err) => console.error(`[background:${label}] failed: ${err?.name || 'Error'}: ${String(err?.message || '').slice(0, 200)}`))
    .finally(() => pending.delete(task));
  pending.add(task);
  return task;
}

export async function drainBackgroundTasks() {
  while (pending.size) {
    await Promise.allSettled([...pending]);
  }
}
