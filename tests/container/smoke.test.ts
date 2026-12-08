import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

test('production image applies/checks schema, serves frontend and requires authentication', { timeout: 180_000 }, async () => {
  const id = `fieldnotes-image-${randomUUID()}`;
  const app = `${id}-app`;
  const env = { ...process.env, POSTGRES_PASSWORD: randomBytes(24).toString('hex'),
    APP_DB_PASSWORD: randomBytes(24).toString('hex') };
  const docker = (args: string[]) => execFileSync('docker', args, {
    env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000,
  }).trim();
  const image = process.env.LAB_TEST_IMAGE ?? 'horizondb-ci';
  let appCreated = false;
  docker(['run', '--detach', '--rm', '--name', id, '--env', 'POSTGRES_PASSWORD',
    '--tmpfs', '/var/lib/postgresql/data', 'postgres:17-alpine']);
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      if (spawnSync('docker', ['exec', id, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']).status === 0) {
        ready = true; break;
      }
      await delay(500);
    }
    assert.ok(ready, 'Disposable PostgreSQL did not become ready.');
    const runtime: NodeJS.ProcessEnv = { ...env, PGHOST: '127.0.0.1', PGPORT: '5432', PGDATABASE: 'postgres',
      PGUSER: 'postgres', PGPASSWORD: env.POSTGRES_PASSWORD, PGSSLMODE: 'disable', MIGRATION_MODE: 'apply' };
    const variables = (names: string[]) => names.flatMap(name => ['--env', name]);
    const run = (args: string[]) => execFileSync('docker', args, {
      env: runtime, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000,
    }).trim();
    const names = ['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGPASSWORD', 'PGSSLMODE', 'MIGRATION_MODE', 'APP_DB_PASSWORD'];
    const common = ['run', '--rm', '--network', `container:${id}`];
    assert.match(run([...common, ...variables(names), image, 'node', 'dist/api/migrate.js']), /migration_completed/);
    runtime.PGUSER = 'fieldnotes_app';
    runtime.PGPASSWORD = env.APP_DB_PASSWORD;
    runtime.MIGRATION_MODE = 'check';
    delete runtime.APP_DB_PASSWORD;
    names.pop();
    assert.match(run([...common, ...variables(names), image, 'node', 'dist/api/migrate.js']), /"applied":0/);
    runtime.ENTRA_TENANT_ID = '11111111-1111-4111-8111-111111111111';
    runtime.ENTRA_CLIENT_ID = '22222222-2222-4222-8222-222222222222';
    run(['run', '--detach', '--rm', '--name', app, '--network', `container:${id}`,
      ...variables([...names, 'ENTRA_TENANT_ID', 'ENTRA_CLIENT_ID']), image]);
    appCreated = true;
    const probe = `
      const assert = (await import('node:assert/strict')).default;
      for (const [path,status] of [['/health/live',200],['/health/ready',200],['/api/config',200],['/',200],['/api/notes',401]]) {
        const res = await fetch('http://127.0.0.1:8080'+path);
        assert.equal(res.status,status,path);
        assert.match(res.headers.get('x-request-id'),/^[0-9a-f-]{36}$/);
        const body = await res.text();
        if(path==='/') {
          const asset=body.match(/src="([^"]+\\.js)"/)[1];
          assert.equal((await fetch('http://127.0.0.1:8080'+asset)).status,200);
        }
      }`;
    ready = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      if (spawnSync('docker', ['exec', app, 'node', '--input-type=module', '-e', probe]).status === 0) {
        ready = true; break;
      }
      await delay(500);
    }
    assert.ok(ready, 'Production frontend/readiness/auth probes failed.');
    const logs = docker(['logs', app]);
    assert.ok(!logs.includes(env.POSTGRES_PASSWORD) && !logs.includes(env.APP_DB_PASSWORD), 'Secrets must not appear in logs.');
  } finally {
    if (appCreated) docker(['rm', '--force', app]);
    docker(['rm', '--force', id]);
  }
});
