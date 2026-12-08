import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPair, SignJWT } from 'jose';
import { tokenVerifier } from '../src/api/auth.ts';
import { databaseConfig } from '../src/api/config.ts';

const tenant = '11111111-1111-4111-8111-111111111111';
const client = '22222222-2222-4222-8222-222222222222';
const oid = '33333333-3333-4333-8333-333333333333';

test('validates signatures, issuer, tenant, audience, expiry and delegated scope', async () => {
  const keys = await generateKeyPair('RS256');
  const verify = tokenVerifier(tenant, client, keys.publicKey);
  const issue = (claims: Record<string, unknown> = {}, audience = client, expires = '5m') =>
    new SignJWT({ oid, tid: tenant, scp: 'access_as_user', ...claims })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(`https://login.microsoftonline.com/${tenant}/v2.0`)
      .setAudience(audience).setIssuedAt().setExpirationTime(expires).sign(keys.privateKey);
  assert.equal((await verify(await issue())).owner, `${tenant}:${oid}`);
  await assert.rejects(verify(await issue({}, 'wrong-api')));
  await assert.rejects(verify(await issue({ tid: 'other-tenant' })));
  await assert.rejects(verify(await issue({ scp: 'User.Read' })));
  await assert.rejects(verify(await issue({}, client, '-1m')));
  await assert.rejects(verify(await issue({ oid: '' })));
  const otherKeys = await generateKeyPair('RS256');
  const forged = await new SignJWT({ oid, tid: tenant, scp: 'access_as_user' })
    .setProtectedHeader({ alg: 'RS256' }).setIssuer(`https://login.microsoftonline.com/${tenant}/v2.0`)
    .setAudience(client).setIssuedAt().setExpirationTime('5m').sign(otherKeys.privateKey);
  await assert.rejects(verify(forged));
});

test('does not permit TLS bypass for a remote database', () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, {
      PGHOST: 'database.example.test', PGUSER: 'app', PGPASSWORD: 'test-only',
      PGDATABASE: 'postgres', PGSSLMODE: 'disable',
    });
    assert.throws(() => databaseConfig(), /loopback/);
    process.env.PGSSLMODE = 'require';
    assert.deepEqual(databaseConfig().ssl, { rejectUnauthorized: true });
    process.env.PGHOST = '127.0.0.1';
    process.env.PGSSLMODE = 'disable';
    assert.equal(databaseConfig().ssl, false);
  } finally {
    process.env = saved;
  }
});
