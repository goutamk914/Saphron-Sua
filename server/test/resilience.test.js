import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { retryDelayMs } from '../src/config/db.js';

const SERVER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BOOT_TIMEOUT_MS = 10_000;
const POLL_MS = 100;

const freePort = () => new Promise((resolve) => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

async function waitForHealth(base) {
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return res.json();
    } catch { /* not listening yet */ }
    await new Promise((r) => { setTimeout(r, POLL_MS); });
  }
  throw new Error('server did not start');
}

test('retry backoff is exponential and capped at 30s', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 10].map(retryDelayMs), [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});

test('server boots and stays up while the database is unreachable, then shuts down cleanly', async () => {
  const port = await freePort();
  // Unreachable DB on purpose: the process must keep serving /api/health and 503 elsewhere.
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(port), MONGODB_URI: 'mongodb://127.0.0.1:1/unreachable' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  try {
    const base = `http://127.0.0.1:${port}`;
    const health = await waitForHealth(base);
    assert.equal(health.ok, true);
    assert.notEqual(health.db, 'connected');
    const api = await fetch(`${base}/api/settings`);
    assert.equal(api.status, 503);
    assert.equal(child.exitCode, null, 'process is still running');
  } finally {
    child.kill('SIGTERM');
  }
  assert.equal(await exited, 0, output);
  assert.match(output, /connection attempt 1/);
  assert.match(output, /SIGTERM received/);
});
