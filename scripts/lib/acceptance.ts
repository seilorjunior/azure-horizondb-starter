import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isNote } from '../../src/shared/notes.js';

export async function acceptance(env = process.env, execute: typeof fetch = fetch) {
  if (env.LAB_ACCEPTANCE_APPROVED !== 'true') {
    throw new Error('Set LAB_ACCEPTANCE_APPROVED=true only for the approved app and two disposable test accounts.');
  }
  const origin = new URL(env.APP_URL ?? '');
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('APP_URL must be the exact approved HTTPS origin, without credentials, path, query or fragment.');
  }
  const a = env.LAB_ACCEPTANCE_TOKEN_A;
  const b = env.LAB_ACCEPTANCE_TOKEN_B;
  if (!a || !b || a === b || /\s/.test(a + b)) throw new Error('Supply two distinct delegated tokens in process environment only.');
  let noteVersion = 1;
  const request = async (path: string, method: string, status: number, token?: string, value?: unknown) => {
    let response: Response;
    try {
      response = await execute(new URL(path, origin), {
        method, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json',
          ...(['PATCH', 'DELETE'].includes(method) ? { 'If-Match': `"${noteVersion}"` } : {}) },
        ...(value === undefined ? {} : { body: JSON.stringify(value) }),
      });
    } catch {
      throw new Error(`Acceptance ${method} ${path} failed at the network/TLS/timeout boundary; no automatic retry was made.`);
    }
    assert.equal(response.status, status, `${method} ${path}: unexpected HTTP status`);
    return response;
  };
  for (const path of ['/health/live', '/health/ready', '/api/config', '/']) await request(path, 'GET', 200);
  await request('/api/notes', 'GET', 401);
  const identity = async (token: string) => {
    const result: unknown = await (await request('/api/me', 'GET', 200, token)).json();
    assert.ok(result && typeof result === 'object' && 'owner' in result && typeof result.owner === 'string');
    return result.owner;
  };
  const ownerA = await identity(a);
  assert.notEqual(await identity(b), ownerA, 'Tokens must belong to different real accounts.');
  let noteId: string | undefined;
  let failure: unknown;
  try {
    const note: unknown = await (await request('/api/notes', 'POST', 201, a, {
      title: `Acceptance ${randomUUID()}`, body: 'Temporary automated acceptance probe; remove after verification.',
    })).json();
    // Capture only a generated valid UUID for scoped cleanup, even if other fields are malformed.
    if (note && typeof note === 'object' && 'id' in note && typeof note.id === 'string'
      && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(note.id)) noteId = note.id;
    assert.ok(isNote(note), 'Created note shape is invalid; inspect the disposable account if no cleanup ID was returned.');
    noteVersion = note.version;
    assert.equal(note.userId, ownerA);
    let found = false;
    let cursor: string | undefined;
    for (let page = 0; page < 100; page++) {
      const result: unknown = await (await request(`/api/notes${cursor ? `?after=${encodeURIComponent(cursor)}` : ''}`, 'GET', 200, a)).json();
      assert.ok(result && typeof result === 'object' && 'items' in result && Array.isArray(result.items)
        && result.items.every(isNote) && 'nextCursor' in result
        && (result.nextCursor === null || typeof result.nextCursor === 'string'));
      if (result.items.some(item => item.id === noteId)) { found = true; break; }
      if (result.nextCursor === null) break;
      assert.notEqual(result.nextCursor, cursor, 'Pagination cursor did not advance.');
      cursor = result.nextCursor;
    }
    assert.ok(found, 'Acceptance note was not visible within 100 pages.');
    const pageB: unknown = await (await request('/api/notes', 'GET', 200, b)).json();
    assert.ok(pageB && typeof pageB === 'object' && 'items' in pageB && Array.isArray(pageB.items)
      && !pageB.items.some(item => item && typeof item === 'object' && 'id' in item && item.id === noteId));
    await request(`/api/notes/${noteId}`, 'PATCH', 404, b, { resolved: true });
    await request(`/api/notes/${noteId}`, 'DELETE', 404, b);
    for (const resolved of [true, false]) {
      const changed: unknown = await (await request(`/api/notes/${noteId}`, 'PATCH', 200, a, { resolved })).json();
      assert.ok(isNote(changed) && changed.id === noteId && changed.resolved === resolved);
      noteVersion = changed.version;
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    if (noteId) {
      try {
        await request(`/api/notes/${noteId}`, 'DELETE', 204, a);
      } catch (error) {
        const message = `Acceptance cleanup failed for generated note ${noteId}; remove it using account A.`;
        if (failure) throw new AggregateError([failure, error], message);
        throw new Error(message, { cause: error });
      }
    }
  }
  return 'PASS: app health, real delegated identities, CRUD/list pagination, cross-owner denial and scoped note cleanup.';
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  acceptance().then(console.log).catch(error => {
    console.error(error instanceof Error ? error.message : 'Acceptance failed.');
    process.exitCode = 1;
  });
}
