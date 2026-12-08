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

test('API throttling precedes authentication, cannot be bypassed with forwarded prefixes and preserves health probes', async () => {
  const events: Record<string, string | number | undefined>[] = [];
  const pool = new Pool();
  let verifications = 0;
  const previous = process.env.CONTAINER_APP_NAME;
  process.env.CONTAINER_APP_NAME = 'fixture-app';
  const app = createApp(pool, async () => {
    verifications++;
    return { owner: 'fixture-owner', displayName: 'Fixture' };
  }, { tenantId: 'public-tenant', clientId: 'public-client' }, false, event => { events.push(event); });
  if (previous === undefined) delete process.env.CONTAINER_APP_NAME;
  else process.env.CONTAINER_APP_NAME = previous;
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    const headers = { Authorization: 'Bearer fixture-token', 'X-Forwarded-For': '192.0.2.1, 198.51.100.1' };
    for (let request = 0; request < 600; request++) {
      const response = await fetch(`${base}/api/me`, { headers });
      assert.equal(response.status, 200);
      await response.arrayBuffer();
    }
    const blocked = await fetch(`${base}/api/notes`, {
      headers: { ...headers, 'X-Forwarded-For': '203.0.113.1, 198.51.100.1' },
    });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    const body: unknown = await blocked.json();
    assert.ok(body && typeof body === 'object' && 'requestId' in body);
    assert.equal(body.requestId, blocked.headers.get('x-request-id'));
    assert.equal(verifications, 600, 'Blocked requests must not verify tokens or reach the database.');
    const independent = await fetch(`${base}/api/me`, {
      headers: { ...headers, 'X-Forwarded-For': '198.51.100.2' },
    });
    assert.equal(independent.status, 200);
    await independent.arrayBuffer();
    const liveness = await fetch(`${base}/health/live`, { headers });
    assert.equal(liveness.status, 200);
    await liveness.arrayBuffer();
    assert.ok(events.some(event => event.event === 'request_throttled' && event.requestId === body.requestId));
    assert.doesNotMatch(JSON.stringify(events), /fixture-token|192\.0\.2|198\.51\.100|203\.0\.113/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await pool.end();
  }
});

test('readiness has an independent limit that bounds database work without throttling liveness or API configuration', async () => {
  const pool = new Pool();
  let queries = 0;
  pool.query = () => {
    queries++;
    return Promise.reject(Object.assign(new Error('Unavailable'), { code: 'ECONNREFUSED' }));
  };
  const server = createApp(pool, async () => { throw new Error('No token expected.'); },
    { tenantId: 'public-tenant', clientId: 'public-client' }, false, () => { })
    .listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    for (let request = 0; request < 60; request++) {
      const response = await fetch(`${base}/health/ready`);
      assert.equal(response.status, 503);
      await response.arrayBuffer();
    }
    const blocked = await fetch(`${base}/health/ready`);
    assert.equal(blocked.status, 429);
    await blocked.arrayBuffer();
    assert.equal(queries, 60);
    for (const path of ['/health/live', '/api/config']) {
      const response = await fetch(base + path);
      assert.equal(response.status, 200);
      await response.arrayBuffer();
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await pool.end();
  }
});
