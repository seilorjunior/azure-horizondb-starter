import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, request } from '../src/web/request.ts';

test('frontend API failures preserve only a validated request reference', async t => {
  const id = '11111111-1111-4111-8111-111111111111';
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ error: 'Database unavailable.' }), {
    status: 503, headers: { 'Content-Type': 'application/json', 'X-Request-ID': id },
  }));
  await assert.rejects(request('/api/notes'), error =>
    error instanceof ApiError && error.status === 503 && error.requestId === id && error.message.includes(id));
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async () => new Response('<html>proxy failure</html>', {
    status: 502, headers: { 'X-Request-ID': 'untrusted-header' },
  }));
  await assert.rejects(request('/api/notes'), error =>
    error instanceof ApiError && !error.message.includes('untrusted-header') && error.status === 502);
});

test('frontend timeouts abort writes without retrying or claiming the write failed', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', (_path: string, options: RequestInit) => {
    calls++;
    return new Promise((_resolve, reject) => {
      options.signal!.addEventListener('abort', () => reject(options.signal!.reason), { once: true });
    });
  });
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(request('/api/notes', { method: 'POST' }, 10), /may have completed/);
    assert.equal(calls, 1);
  } finally {
    clearTimeout(keepAlive);
  }
});
