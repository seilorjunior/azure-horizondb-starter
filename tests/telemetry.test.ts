import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { Pool } from 'pg';
import { createApp } from '../src/api/app.ts';

test('request logs correlate failures, measure latency, bound routes and do not leak request or database secrets', async () => {
  const events: Record<string, string | number | undefined>[] = [];
  const pool = new Pool();
  pool.query = () => Promise.reject(Object.assign(new Error('password=must-not-leak'), { code: '28P01' }));
  const server = createApp(pool, async () => { throw new Error('token=must-not-leak'); },
    { tenantId: 'public-tenant', clientId: 'public-client' }, false, event => { events.push(event); })
    .listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    const readiness = await fetch(`${base}/health/ready?secret=must-not-leak`, {
      headers: { 'X-Request-ID': 'must-not-leak' },
    });
    assert.equal(readiness.status, 503);
    const id = readiness.headers.get('x-request-id');
    assert.match(id ?? '', /^[0-9a-f-]{36}$/);
    await readiness.arrayBuffer();
    const denied = await fetch(`${base}/api/notes/private-id?secret=must-not-leak`, {
      headers: { Authorization: 'Bearer must-not-leak' },
    });
    assert.equal(denied.status, 401);
    await denied.arrayBuffer();
    const missing = await fetch(`${base}/unmatched-must-not-leak`);
    await missing.arrayBuffer();
    const request = events.find(event => event.event === 'http_request' && event.requestId === id);
    assert.equal(request?.route, '/health/ready');
    assert.equal(request?.status, 503);
    assert.ok(typeof request.durationMs === 'number' && request.durationMs >= 0);
    assert.ok(events.some(event => event.event === 'database_readiness_failed'
      && event.requestId === id && event.code === '28P01' && event.action?.toString().includes('role')));
    assert.doesNotMatch(JSON.stringify(events), /must-not-leak|private-id/);
    assert.ok(events.some(event => event.route === 'unmatched'));
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await pool.end();
  }
});
