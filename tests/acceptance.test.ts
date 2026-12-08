import assert from 'node:assert/strict';
import test from 'node:test';
import { acceptance } from '../scripts/lib/acceptance.ts';

const settings = { LAB_ACCEPTANCE_APPROVED: 'true', APP_URL: 'https://app.example.invalid',
  LAB_ACCEPTANCE_TOKEN_A: 'token-a', LAB_ACCEPTANCE_TOKEN_B: 'token-b' };
const id = '11111111-1111-4111-8111-111111111111';

test('live acceptance is opt-in and rejects insecure origins before any network call', async () => {
  const denied: typeof fetch = async () => { throw new Error('Must not contact the network'); };
  await assert.rejects(acceptance({}, denied), /LAB_ACCEPTANCE_APPROVED/);
  await assert.rejects(acceptance({ ...settings, APP_URL: 'http://localhost' }, denied), /HTTPS/);
  await assert.rejects(acceptance({ ...settings, LAB_ACCEPTANCE_TOKEN_B: 'token-a' }, denied), /distinct/);
});

test('acceptance cleans only its generated note, including when cross-owner enforcement fails', async () => {
  for (const wrongOwnerAccess of [false, true]) {
    let deleted = 0;
    let version = 1;
    const execute: typeof fetch = async (input, init) => {
      assert.equal(init?.redirect, 'error');
      const url = new URL(String(input));
      const token = new Headers(init?.headers).get('Authorization');
      let status = 200;
      let body: unknown = {};
      if (url.pathname === '/api/me') body = { owner: token === 'Bearer token-a' ? 'owner-a' : 'owner-b' };
      if (url.pathname === '/api/notes') {
        if (!token) status = 401;
        else if (init?.method === 'POST') {
          status = 201; body = { id, title: 'Probe', body: 'Probe', resolved: false, userId: 'owner-a', version };
        } else body = { items: token === 'Bearer token-a'
          ? [{ id, title: 'Probe', body: 'Probe', resolved: false, userId: 'owner-a', version }] : [], nextCursor: null };
      }
      if (url.pathname.endsWith(`/${id}`)) {
        if (token === 'Bearer token-b') status = wrongOwnerAccess ? 200 : 404;
        else if (init?.method === 'DELETE') {
          assert.equal(new Headers(init.headers).get('If-Match'), `"${version}"`);
          deleted++; return new Response(null, { status: 204 });
        } else {
          assert.equal(new Headers(init?.headers).get('If-Match'), `"${version}"`);
          body = { id, title: 'Probe', body: 'Probe', resolved: JSON.parse(String(init?.body)).resolved, userId: 'owner-a', version: ++version };
        }
      }
      return Response.json(body, { status });
    };
    if (wrongOwnerAccess) await assert.rejects(acceptance(settings, execute));
    else assert.match(await acceptance(settings, execute), /PASS/);
    assert.equal(deleted, 1);
  }
});
