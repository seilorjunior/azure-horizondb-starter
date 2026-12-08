import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../../src/api/app.ts';
import { tokenVerifier } from '../../src/api/auth.ts';
import { isNote } from '../../src/shared/notes.ts';
import { loadMigrations, migrate, type Migration } from '../../src/api/migrations.ts';

const docker = (args: string[], env = process.env) =>
  execFileSync('docker', args, { encoding: 'utf8', env, timeout: 180_000 }).trim();

test('PostgreSQL: migration, real authenticated CRUD, isolation, pagination and persistence', { timeout: 240_000 }, async () => {
  const container = `fieldnotes-test-${randomUUID()}`;
  const password = randomBytes(24).toString('hex');
  const appPassword = randomBytes(24).toString('hex');
  docker([
    'run', '--detach', '--rm', '--name', container, '--env', 'POSTGRES_PASSWORD',
    '--publish', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql/data',
    'postgres:17-alpine',
  ], { ...process.env, POSTGRES_PASSWORD: password });
  let admin: Pool | undefined;
  let appPool: Pool | undefined;
  let server: ReturnType<ReturnType<typeof createApp>['listen']> | undefined;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      const check = spawnSync('docker', ['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { timeout: 5000 });
      if (check.status === 0) { ready = true; break; }
      await delay(1000);
    }
    assert.ok(ready, 'Task-scoped PostgreSQL container did not become ready.');
    const binding = docker(['port', container, '5432/tcp']);
    const port = Number(binding.split(':').at(-1));
    const config = { host: '127.0.0.1', port, user: 'postgres', password, database: 'postgres' };
    const migrationEnv = {
      ...process.env, PGHOST: config.host, PGPORT: String(port), PGDATABASE: 'postgres',
      PGUSER: 'postgres', PGPASSWORD: password, PGSSLMODE: 'disable', APP_DB_PASSWORD: appPassword,
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const migration = spawnSync(process.execPath, ['--import', 'tsx', 'src/api/migrate.ts'], {
        env: migrationEnv, encoding: 'utf8', timeout: 30_000,
      });
      assert.equal(migration.status, 0, `Migration failed: ${migration.stderr}`);
    }
    admin = new Pool(config);
    appPool = new Pool({ ...config, user: 'fieldnotes_app', password: appPassword });
    const history = await admin.query('SELECT version FROM field_notes.schema_migrations');
    assert.deepEqual(history.rows, [{ version: '001_notes.sql' }], 'Rerunning must not duplicate history.');
    const migrations = await loadMigrations();
    const sql = 'CREATE TABLE field_notes.migration_probe (id integer)';
    const next: Migration = {
      version: '002_probe.sql', sql, checksum: createHash('sha256').update(sql).digest('hex'),
    };
    const adminClient = await admin.connect();
    const appClient = await appPool.connect();
    try {
      await assert.rejects(migrate(appClient, [...migrations, next], 'check'), /pending/);
      assert.equal(await migrate(adminClient, [...migrations, next], 'apply', appPassword), 1);
      assert.equal(await migrate(adminClient, [...migrations, next], 'apply', appPassword), 0);
      assert.equal(await migrate(appClient, [...migrations, next], 'check'), 0);
      await assert.rejects(migrate(adminClient,
        [{ ...migrations[0], checksum: 'tampered' }, next], 'apply', appPassword), /immutable/);
      const badSql = 'CREATE TABLE field_notes.rollback_probe (id integer); SELECT * FROM field_notes.nonexistent';
      await assert.rejects(migrate(adminClient, [...migrations, next, {
        version: '003_failure.sql', sql: badSql, checksum: createHash('sha256').update(badSql).digest('hex'),
      }], 'apply', appPassword));
      const rolledBack = await admin.query("SELECT to_regclass('field_notes.rollback_probe') AS probe");
      assert.equal(rolledBack.rows[0].probe, null, 'Failed migration DDL must roll back.');
      assert.equal((await admin.query('SELECT count(*)::int AS count FROM field_notes.schema_migrations')).rows[0].count, 2);
      await assert.rejects(appClient.query("DELETE FROM field_notes.schema_migrations"), /permission denied/);
    } finally {
      adminClient.release();
      appClient.release();
    }
    const privileges = await appPool.query<{ can_create: boolean }>(
      "SELECT has_schema_privilege(current_user, 'field_notes', 'CREATE') AS can_create",
    );
    assert.equal(privileges.rows[0].can_create, false, 'API role must not create tables.');
    const tenantId = '11111111-1111-4111-8111-111111111111';
    const clientId = '22222222-2222-4222-8222-222222222222';
    const keys = await generateKeyPair('RS256');
    const issue = (oid: string) => new SignJWT({ oid, tid: tenantId, scp: 'access_as_user' })
      .setProtectedHeader({ alg: 'RS256' }).setIssuedAt().setExpirationTime('5m')
      .setIssuer(`https://login.microsoftonline.com/${tenantId}/v2.0`).setAudience(clientId).sign(keys.privateKey);
    const aId = randomUUID();
    const tokenA = await issue(aId);
    const tokenB = await issue(randomUUID());
    const verify = tokenVerifier(tenantId, clientId, keys.publicKey);
    server = createApp(appPool, verify, { tenantId, clientId }, false).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    const request = (path: string, method = 'GET', token?: string, value?: unknown) => fetch(base + path, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
      ...(value === undefined ? {} : { body: JSON.stringify(value) }),
    });
    assert.equal((await request('/health/ready')).status, 200);
    assert.equal((await request('/api/notes')).status, 401);
    assert.equal((await request('/api/notes', 'GET', 'forged-token')).status, 401);
    assert.equal((await request('/api/notes', 'POST', tokenA, { title: 'X', body: 'Y', userId: 'victim' })).status, 400);
    const created = await request('/api/notes', 'POST', tokenA, { title: ' A ', body: ' B ' });
    assert.equal(created.status, 201);
    const note: unknown = await created.json();
    assert.ok(isNote(note));
    assert.equal(note.title, 'A');
    assert.equal(note.userId, `${tenantId}:${aId}`);
    assert.equal((await request(`/api/notes/${note.id}`, 'PATCH', tokenB, { resolved: true })).status, 404);
    assert.equal((await request(`/api/notes/${note.id}`, 'DELETE', tokenB)).status, 404);
    assert.equal((await request(`/api/notes/${note.id}`, 'PATCH', tokenA, { resolved: true, userId: 'victim' })).status, 400);
    assert.equal((await request(`/api/notes/${note.id}`, 'PATCH', tokenA, { resolved: 'false' })).status, 400);
    const updated = await request(`/api/notes/${note.id}`, 'PATCH', tokenA, { resolved: true });
    assert.equal(updated.status, 200);
    const updatedNote: unknown = await updated.json();
    assert.ok(isNote(updatedNote) && updatedNote.resolved);
    // Keep this API process running across an additive schema change.
    const additiveSql = 'ALTER TABLE field_notes.note ADD COLUMN recovery_marker text';
    const expanded: Migration = {
      version: '003_expand.sql', sql: additiveSql, checksum: createHash('sha256').update(additiveSql).digest('hex'),
    };
    const expansionClient = await admin.connect();
    try {
      await migrate(expansionClient, [...migrations, next, expanded], 'apply', appPassword);
      await assert.rejects(migrate(expansionClient, migrations, 'check'), /immutable/,
        'An older image must not silently rewrite newer migration history.');
    } finally {
      expansionClient.release();
    }
    const compatible = await (await request('/api/notes', 'GET', tokenA)).json();
    assert.ok(compatible.items.some((item: { id: string }) => item.id === note.id),
      'The original running API must work after a backwards-compatible expansion.');
    const otherPage = await request('/api/notes', 'GET', tokenB);
    assert.deepEqual(await otherPage.json(), { items: [], nextCursor: null });
    assert.equal((await request('/api/notes?after=invalid', 'GET', tokenA)).status, 400);
    for (let index = 0; index < 26; index++) {
      assert.equal((await request('/api/notes', 'POST', tokenA, { title: `Note ${index}`, body: 'Pagination' })).status, 201);
    }
    const first = await (await request('/api/notes', 'GET', tokenA)).json();
    assert.equal(first.items.length, 25);
    assert.equal(typeof first.nextCursor, 'string');
    const second = await (await request(`/api/notes?after=${first.nextCursor}`, 'GET', tokenA)).json();
    assert.equal(second.items.length, 2);
    assert.equal(second.nextCursor, null);
    assert.equal(new Set([...first.items, ...second.items].map((item: { id: string }) => item.id)).size, 27);
    const disposable = first.items.find((item: { id: string }) => item.id !== note.id);
    assert.ok(disposable);
    assert.equal((await request(`/api/notes/${disposable.id}`, 'DELETE', tokenA)).status, 204);
    assert.equal((await request(`/api/notes/${disposable.id}`, 'DELETE', tokenA)).status, 404);
    await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    server = undefined;
    await appPool.end();
    appPool = new Pool({ ...config, user: 'fieldnotes_app', password: appPassword });
    const persisted = await appPool.query('SELECT resolved FROM field_notes.note WHERE id = $1', [note.id]);
    assert.equal(persisted.rows[0].resolved, true, 'Data must survive API connection-pool recreation.');
    await appPool.end();
    appPool = undefined;
    const expectedRows = await admin.query('SELECT id, title, body, resolved, owner_id FROM field_notes.note ORDER BY id');
    const expectedHistory = await admin.query('SELECT version, checksum FROM field_notes.schema_migrations ORDER BY version');
    const dump = execFileSync('docker', ['exec', container, 'pg_dump', '-U', 'postgres', '-d', 'postgres',
      '--format=custom', '--schema=field_notes'], { timeout: 30_000 });
    await admin.query('CREATE DATABASE restore_probe');
    execFileSync('docker', ['exec', '-i', container, 'pg_restore', '-U', 'postgres', '-d', 'restore_probe',
      '--exit-on-error', '--no-owner'], { input: dump, timeout: 30_000 });
    const restored = new Pool({ ...config, database: 'restore_probe', user: 'fieldnotes_app', password: appPassword });
    try {
      assert.deepEqual((await restored.query('SELECT id, title, body, resolved, owner_id FROM field_notes.note ORDER BY id')).rows,
        expectedRows.rows, 'Dump/restore must preserve all note data and role read grants.');
      assert.deepEqual((await restored.query('SELECT version, checksum FROM field_notes.schema_migrations ORDER BY version')).rows,
        expectedHistory.rows, 'Restore must preserve immutable migration history.');
      await assert.rejects(restored.query('DELETE FROM field_notes.schema_migrations'), /permission denied/);
    } finally {
      await restored.end();
    }
    // Validate the independent educational SQL exercises against real PostgreSQL too.
    for (const file of ['01-inspect.sql', '02-create-and-seed.sql', '03-transactions.sql', '04-analytics.sql']) {
      await admin.query(await readFile(`sql/${file}`, 'utf8'));
    }
    const checks = await admin.query(await readFile('sql/03-transactions.sql', 'utf8'));
    const finalResult = Array.isArray(checks) ? checks.at(-1) : checks;
    assert.ok(finalResult?.rows.length);
    for (const name of ['three_seed_records', 'one_resolved_record', 'two_open_records', 'rollback_preserved_titles']) {
      assert.equal(finalResult.rows[0][name], true, name);
    }
    await admin.query(await readFile('sql/90-cleanup.sql', 'utf8'));
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    if (appPool) await appPool.end();
    if (admin) await admin.end();
    docker(['rm', '--force', container]);
  }
});
