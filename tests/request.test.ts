import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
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

test('a lost write response is uncertain, is not retried and can be reconciled by reading', async t => {
  const saved: { title: string }[] = [];
  let writes = 0;
  t.mock.method(globalThis, 'fetch', async (_path: string, options?: RequestInit) => {
    if (options?.method === 'POST') {
      writes++;
      saved.push(JSON.parse(String(options.body)));
      throw new TypeError('fetch failed');
    }
    return Response.json({ items: saved });
  });
  await assert.rejects(request('/api/notes', {
    method: 'POST', body: JSON.stringify({ title: 'Committed before disconnect' }),
  }), error => error instanceof ApiError && error.status === 0
    && error.message.includes('may have completed; refresh before submitting again'));
  assert.deepEqual(await request('/api/notes'), { items: [{ title: 'Committed before disconnect' }] });
  assert.equal(writes, 1);
});

test('a disconnect after write response headers preserves uncertain-outcome guidance', async () => {
  let writes = 0;
  const saved: { title: string }[] = [];
  const server = createServer((req, res) => {
    if (req.method === 'POST') {
      writes++;
      saved.push({ title: 'Committed before body disconnect' });
      res.writeHead(201, { 'Content-Type': 'application/json', 'Content-Length': '1000' });
      res.write('{"title":', () => { res.destroy(); });
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ items: saved }));
    }
  }).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const url = `http://127.0.0.1:${address.port}/api/notes`;
    await assert.rejects(request(url, { method: 'POST' }), error =>
      error instanceof ApiError && error.status === 0
      && error.message.includes('may have completed; refresh before submitting again'));
    assert.deepEqual(await request(url), { items: [{ title: 'Committed before body disconnect' }] });
    assert.equal(writes, 1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
