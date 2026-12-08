import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../../src/api/app.ts';
import { tokenVerifier } from '../../src/api/auth.ts';
import { isNote, type FieldNoteRecord } from '../../src/shared/notes.ts';
import { loadMigrations, migrate, migrationFailure, type Migration } from '../../src/api/migrations.ts';
import { request as browserRequest } from '../../src/web/request.ts';

const docker = (args: string[], env = process.env) =>
  execFileSync('docker', args, { encoding: 'utf8', env, timeout: 180_000 }).trim();

test('PostgreSQL application scenarios', { timeout: 240_000 }, async t => {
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
    admin = new Pool(config);
    const database = admin;
    const migrations = await loadMigrations();
    const migrationEnv = {
      ...process.env, PGHOST: config.host, PGPORT: String(port), PGDATABASE: 'postgres',
      PGUSER: 'postgres', PGPASSWORD: password, PGSSLMODE: 'disable', APP_DB_PASSWORD: appPassword,
    };
    await t.test('upgrades existing notes without changing migration 001 and reruns idempotently', async () => {
      const client = await database.connect();
      const legacyId = randomUUID();
      try {
        await migrate(client, migrations.slice(0, 1), 'apply', appPassword);
        await client.query(`INSERT INTO field_notes.note (id, owner_id, title, body, updated_at)
          VALUES ($1, 'legacy-owner', 'Legacy note', 'Preserve me', '2020-01-01')`, [legacyId]);
        for (let attempt = 0; attempt < 2; attempt++) {
          const migration = spawnSync(process.execPath, ['--import', 'tsx', 'src/api/migrate.ts'], {
            env: migrationEnv, encoding: 'utf8', timeout: 30_000,
          });
          assert.equal(migration.status, 0, `Migration failed: ${migration.stderr}`);
        }
        const history = await client.query('SELECT version FROM field_notes.schema_migrations ORDER BY version');
        assert.deepEqual(history.rows, migrations.map(({ version }) => ({ version })));
        const legacy = await client.query('SELECT title, created_at, updated_at FROM field_notes.note WHERE id = $1', [legacyId]);
        assert.equal(legacy.rows[0].title, 'Legacy note');
        assert.ok(legacy.rows[0].created_at > legacy.rows[0].updated_at,
          'Legacy creation time is backfilled at migration time, not inferred from last update.');
      } finally {
        await client.query('DELETE FROM field_notes.note WHERE id = $1', [legacyId]);
        client.release();
      }
    });
    appPool = new Pool({ ...config, user: 'fieldnotes_app', password: appPassword });
    const application = appPool;
    const sql = 'CREATE TABLE field_notes.migration_probe (id integer)';
    const next: Migration = {
      version: '004_probe.sql', sql, checksum: createHash('sha256').update(sql).digest('hex'),
    };
    const manifest = [...migrations, next];
    await t.test('checks immutable history, rolls back failures and restricts application grants', async () => {
      const adminClient = await database.connect();
      const appClient = await application.connect();
      try {
        await assert.rejects(migrate(appClient, manifest, 'check'), error => {
          const failure = migrationFailure(error);
          assert.equal(failure.stage, 'history');
          assert.equal(failure.version, next.version);
          assert.equal(failure.category, 'pending_migrations');
          return true;
        });
        assert.equal(await migrate(adminClient, manifest, 'apply', appPassword), 1);
        assert.equal(await migrate(adminClient, manifest, 'apply', appPassword), 0);
        assert.equal(await migrate(appClient, manifest, 'check'), 0);
        await assert.rejects(migrate(adminClient,
          [{ ...migrations[0], checksum: 'tampered' }, ...manifest.slice(1)], 'apply', appPassword), error => {
          assert.equal(migrationFailure(error).version, migrations[0].version);
          assert.equal(migrationFailure(error).category, 'history_mismatch');
          return true;
        });
        const badSql = 'CREATE TABLE field_notes.rollback_probe (id integer); SELECT * FROM field_notes.nonexistent';
        await assert.rejects(migrate(adminClient, [...manifest, {
          version: '005_failure.sql', sql: badSql, checksum: createHash('sha256').update(badSql).digest('hex'),
        }], 'apply', appPassword), error => {
          assert.equal(migrationFailure(error).stage, 'apply');
          assert.equal(migrationFailure(error).version, '005_failure.sql');
          assert.equal(migrationFailure(error).code, '42P01');
          return true;
        });
        const rolledBack = await database.query("SELECT to_regclass('field_notes.rollback_probe') AS probe");
        assert.equal(rolledBack.rows[0].probe, null, 'Failed migration DDL must roll back.');
        assert.equal((await database.query('SELECT count(*)::int AS count FROM field_notes.schema_migrations')).rows[0].count, manifest.length);
        await assert.rejects(appClient.query('DELETE FROM field_notes.schema_migrations'), /permission denied/);
        const privileges = await appClient.query<{ can_create: boolean }>(
          "SELECT has_schema_privilege(current_user, 'field_notes', 'CREATE') AS can_create",
        );
        assert.equal(privileges.rows[0].can_create, false, 'API role must not create tables.');
      } finally {
        adminClient.release();
        appClient.release();
      }
    });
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
    const request = (path: string, method = 'GET', token?: string, value?: unknown,
      headers: Record<string, string> = {}) => fetch(base + path, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json',
        ...(['PATCH', 'DELETE'].includes(method) ? { 'If-Match': '"1"' } : {}), ...headers },
      ...(value === undefined ? {} : { body: JSON.stringify(value) }),
    });
    const createNote = async (token: string, title: string) => {
      const response = await request('/api/notes', 'POST', token, { title, body: 'Scenario details' });
      assert.equal(response.status, 201);
      const note: unknown = await response.json();
      assert.ok(isNote(note));
      return note;
    };
    const page = async (token: string, cursor?: string): Promise<{ items: FieldNoteRecord[]; nextCursor: string | null }> => {
      const response = await request(`/api/notes${cursor ? `?after=${encodeURIComponent(cursor)}` : ''}`, 'GET', token);
      assert.equal(response.status, 200);
      return response.json();
    };
    await t.test('validates authentication, request shapes and per-owner CRUD', async () => {
      assert.equal((await request('/health/ready')).status, 200);
      assert.equal((await request('/api/notes')).status, 401);
      assert.equal((await request('/api/notes', 'GET', 'forged-token')).status, 401);
      assert.equal((await request('/api/notes', 'POST', tokenA, { title: 'X', body: 'Y', userId: 'victim' })).status, 400);
      const note = await createNote(tokenA, ' A ');
      assert.equal(note.title, 'A');
      assert.equal(note.userId, `${tenantId}:${aId}`);
      assert.equal((await request(`/api/notes/${note.id}`, 'PATCH', tokenB, { resolved: true })).status, 404);
      assert.equal((await request(`/api/notes/${note.id}`, 'DELETE', tokenB)).status, 404);
      assert.equal((await request(`/api/notes/${note.id}`, 'PATCH', tokenA, { resolved: true, userId: 'victim' })).status, 400);
      assert.equal((await request(`/api/notes/${note.id}`, 'PATCH', tokenA, { resolved: 'false' })).status, 400);
      for (const [index, resolved] of [true, false].entries()) {
        const updated = await request(`/api/notes/${note.id}`, 'PATCH', tokenA, { resolved }, { 'If-Match': `"${index + 1}"` });
        assert.equal(updated.status, 200);
        const changed: unknown = await updated.json();
        assert.ok(isNote(changed) && changed.resolved === resolved);
      }
      assert.deepEqual(await page(tokenB), { items: [], nextCursor: null });
      assert.equal((await request(`/api/notes/${note.id}`, 'DELETE', tokenA, undefined, { 'If-Match': '"3"' })).status, 204);
      assert.equal((await request(`/api/notes/${note.id}`, 'DELETE', tokenA)).status, 404);
    });
    await t.test('paginates newest-first across timestamp ties, microseconds, inserts and cursor deletion', async () => {
      const oid = randomUUID();
      const token = await issue(oid);
      const owner = `${tenantId}:${oid}`;
      const seeded = Array.from({ length: 30 }, (_, index) => ({
        id: randomUUID(),
        createdAt: `2026-01-01T00:00:00.${index < 27 ? '123455' : index < 29 ? '123456' : '123457'}Z`,
      }));
      for (const note of seeded) {
        await database.query(`INSERT INTO field_notes.note (id, owner_id, title, body, created_at)
          VALUES ($1, $2, 'Paging fixture', 'Details', $3)`, [note.id, owner, note.createdAt]);
      }
      seeded.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      const first = await page(token);
      assert.deepEqual(first.items.map(note => note.id), seeded.slice(0, 25).map(note => note.id));
      assert.ok(first.nextCursor);
      const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
      for (const after of ['invalid', randomUUID(), 'x'.repeat(201), encoded([]),
        encoded(['0000-01-01T00:00:00.123456Z', randomUUID(), '', 'all']),
        encoded(['2026-02-30T00:00:00.123456Z', randomUUID(), '', 'all']),
        encoded(['2026-01-01T00:00:00.123456Z', 'invalid-id', '', 'all']),
        encoded(['2026-01-01T00:00:00.123456Z', randomUUID(), 'extra'])]) {
        assert.equal((await request(`/api/notes?after=${after}`, 'GET', token)).status, 400);
      }
      assert.equal((await request('/api/notes?after=a&after=b', 'GET', token)).status, 400);
      await request(`/api/notes/${first.items[0].id}`, 'PATCH', token, { resolved: true });
      const timestamp = await database.query("SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS value FROM field_notes.note WHERE id = $1",
        [first.items[0].id]);
      assert.equal(timestamp.rows[0].value, seeded[0].createdAt, 'Resolving must not change creation order.');
      assert.equal((await request(`/api/notes/${first.items[24].id}`, 'DELETE', token)).status, 204);
      const newest = await createNote(token, 'Newest note beyond a full page');
      assert.equal((await page(token)).items[0].id, newest.id, 'A new note must be visible on the first page.');
      const second = await page(token, first.nextCursor);
      assert.deepEqual(second.items.map(note => note.id), seeded.slice(25).map(note => note.id));
      assert.equal(second.nextCursor, null);
      assert.equal(new Set([...first.items, ...second.items].map(note => note.id)).size, 30);
      assert.deepEqual(await page(tokenB, first.nextCursor), { items: [], nextCursor: null });
    });
    await t.test('searches literal owner-scoped content, filters status and binds cursors to filters', async () => {
      const token = await issue(randomUUID());
      for (let i = 0; i < 28; i++) await createNote(token, `Literal %_ Needle ${i}`);
      const target = await createNote(token, 'Other title');
      await request(`/api/notes/${target.id}`, 'PATCH', token, { title: target.title, body: 'Details-only Needle' });
      await request(`/api/notes/${target.id}`, 'PATCH', token, { resolved: true }, { 'If-Match': '"2"' });
      const first = await (await request('/api/notes?q=needle&status=open', 'GET', token)).json();
      assert.equal(first.items.length, 25);
      assert.ok(first.items.every((note: FieldNoteRecord) => !note.resolved));
      const tail = await (await request(`/api/notes?q=needle&status=open&after=${first.nextCursor}`, 'GET', token)).json();
      assert.equal(tail.items.length, 3);
      assert.equal(new Set([...first.items, ...tail.items].map(note => note.id)).size, 28);
      assert.equal((await request(`/api/notes?q=changed&status=open&after=${first.nextCursor}`, 'GET', token)).status, 400);
      assert.equal((await request(`/api/notes?q=needle&status=resolved&after=${first.nextCursor}`, 'GET', token)).status, 400);
      const resolved = await (await request('/api/notes?q=details-only&status=resolved', 'GET', token)).json();
      assert.deepEqual(resolved.items.map((note: FieldNoteRecord) => note.id), [target.id]);
      const literal = await (await request('/api/notes?q=%25_', 'GET', token)).json();
      assert.equal(literal.items.length, 25);
      assert.ok(literal.items.every((note: FieldNoteRecord) => note.title.includes('%_')));
      assert.equal((await (await request('/api/notes?q=needle', 'GET', tokenB)).json()).items.length, 0);
      for (const query of ['status=invalid', 'q=a&q=b', 'q=' + 'x'.repeat(121), 'q=%00']) {
        assert.equal((await request(`/api/notes?${query}`, 'GET', token)).status, 400);
      }
    });
    await t.test('edits with version preconditions and never overwrites newer or other-owner notes', async () => {
      const note = await createNote(tokenA, 'Edit original');
      const path = `/api/notes/${note.id}`;
      const edit = { title: 'Edited title', body: 'Edited details' };
      assert.equal((await request(path, 'PATCH', tokenA, edit, { 'If-Match': '' })).status, 428);
      assert.equal((await request(path, 'DELETE', tokenA, undefined, { 'If-Match': '1' })).status, 428);
      assert.equal((await request(path, 'PATCH', tokenB, edit)).status, 404);
      const changed = await (await request(path, 'PATCH', tokenA, edit)).json();
      assert.equal(changed.version, 2);
      assert.equal(changed.title, edit.title);
      assert.equal(changed.userId, note.userId);
      assert.equal((await request(path, 'PATCH', tokenA, { title: 'Stale', body: 'Old draft' })).status, 409);
      assert.equal((await request(path, 'DELETE', tokenA)).status, 409);
      assert.equal((await request(path, 'GET', tokenB)).status, 404);
      assert.equal((await (await request(path, 'GET', tokenA)).json()).title, edit.title);
      assert.equal((await request(path, 'DELETE', tokenA, undefined, { 'If-Match': '"2"' })).status, 204);
      assert.equal((await request(path, 'PATCH', tokenA, edit)).status, 404);
    });
    await t.test('deduplicates concurrent deliberate creation retries by owner and retains deletion tombstones', async () => {
      const key = randomUUID();
      const headers = { 'Idempotency-Key': key };
      const input = { title: 'Retry once', body: 'Synthetic retry evidence' };
      const replies = await Promise.all(Array.from({ length: 5 }, (_, index) =>
        request('/api/notes', 'POST', tokenA, input, { 'Idempotency-Key': index % 2 ? key.toUpperCase() : key })));
      assert.equal(replies.filter(reply => reply.status === 201).length, 1);
      assert.ok(replies.every(reply => reply.status === 200 || reply.status === 201));
      const records: FieldNoteRecord[] = await Promise.all(replies.map(reply => reply.json()));
      assert.equal(new Set(records.map(note => note.id)).size, 1);
      const replay = await request('/api/notes', 'POST', tokenA, input, headers);
      assert.equal(replay.headers.get('Idempotency-Replayed'), 'true');
      assert.equal((await request('/api/notes', 'POST', tokenA, { ...input, body: 'Different' }, headers)).status, 409);
      const other = await (await request('/api/notes', 'POST', tokenB, input, headers)).json();
      assert.notEqual(other.id, records[0].id);
      assert.equal((await request('/api/notes', 'POST', tokenA, input, { 'Idempotency-Key': 'invalid' })).status, 400);
      await request(`/api/notes/${records[0].id}`, 'DELETE', tokenA);
      assert.equal((await request('/api/notes', 'POST', tokenA, input, headers)).status, 410);
      await database.query('UPDATE field_notes.note_request SET expires_at = clock_timestamp() - interval \'1 second\' WHERE owner_id = $1 AND request_key = $2',
        [records[0].userId, key]);
      const renewed = await request('/api/notes', 'POST', tokenA, input, headers);
      assert.equal(renewed.status, 201);
      assert.notEqual((await renewed.json()).id, records[0].id);
    });
    await t.test('reports an uncertain write after a committed PostgreSQL save loses its response without retrying', async () => {
      const token = await issue(randomUUID());
      const input = { title: 'Committed response lost', body: 'Synthetic retry scenario' };
      const key = { 'Idempotency-Key': randomUUID() };
      let saves = 0;
      let committed: FieldNoteRecord | undefined;
      let failure: unknown;
      const dropped = createServer((_req, res) => {
        saves++;
        void request('/api/notes', 'POST', token, input, key).then(async response => {
          assert.equal(response.status, 201);
          const note: unknown = await response.json();
          assert.ok(isNote(note));
          committed = note;
          // Deliberately never forward the successful response to the browser.
        }).catch(error => {
          failure = error;
          res.writeHead(502).end();
        });
      }).listen(0, '127.0.0.1');
      try {
        await once(dropped, 'listening');
        const address = dropped.address();
        assert.ok(address && typeof address === 'object');
        await assert.rejects(browserRequest(`http://127.0.0.1:${address.port}/api/notes`,
          { method: 'POST' }, 3000), /may have completed; refresh before submitting again/);
        assert.equal(failure, undefined);
        assert.ok(committed, 'The server must have committed before the client timeout.');
        const refreshed = await page(token);
        assert.deepEqual(refreshed.items.map(note => note.id), [committed.id]);
        assert.equal(saves, 1, 'Timeouts must never automatically retry a write.');
        const deliberateRetry = await request('/api/notes', 'POST', token, input, key);
        assert.equal(deliberateRetry.status, 200);
        assert.equal((await deliberateRetry.json()).id, committed.id);
        assert.equal((await page(token)).items.length, 1, 'A deliberate same-key retry must not duplicate the committed note.');
      } finally {
        dropped.closeAllConnections();
        await new Promise<void>((resolve, reject) => dropped.close(error => error ? reject(error) : resolve()));
      }
    });
    await t.test('keeps the running API compatible after an additive schema change', async () => {
      const note = await createNote(tokenA, 'Additive compatibility');
      const additiveSql = 'ALTER TABLE field_notes.note ADD COLUMN recovery_marker text';
      const expanded: Migration = {
        version: '005_expand.sql', sql: additiveSql, checksum: createHash('sha256').update(additiveSql).digest('hex'),
      };
      const client = await database.connect();
      try {
        await migrate(client, [...manifest, expanded], 'apply', appPassword);
        await assert.rejects(migrate(client, migrations, 'check'), /immutable/,
          'An older image must not silently rewrite newer migration history.');
      } finally {
        client.release();
      }
      assert.ok((await page(tokenA)).items.some(item => item.id === note.id));
    });
    const retained = await createNote(tokenA, 'Persistence probe');
    await request(`/api/notes/${retained.id}`, 'PATCH', tokenA, { resolved: true });
    await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    server = undefined;
    await appPool.end();
    appPool = new Pool({ ...config, user: 'fieldnotes_app', password: appPassword });
    await t.test('persists data across application pool recreation', async () => {
      const persisted = await appPool!.query('SELECT resolved FROM field_notes.note WHERE id = $1', [retained.id]);
      assert.equal(persisted.rows[0].resolved, true, 'Data must survive API connection-pool recreation.');
    });
    await appPool.end();
    appPool = undefined;
    await t.test('restores note data, creation timestamps, history and restricted grants', async () => {
      const expectedRows = await database.query('SELECT id, title, body, resolved, owner_id, created_at, version FROM field_notes.note ORDER BY id');
      const expectedRequests = await database.query('SELECT * FROM field_notes.note_request ORDER BY owner_id, request_key');
      const expectedHistory = await database.query('SELECT version, checksum FROM field_notes.schema_migrations ORDER BY version');
      const dump = execFileSync('docker', ['exec', container, 'pg_dump', '-U', 'postgres', '-d', 'postgres',
        '--format=custom', '--schema=field_notes'], { timeout: 30_000 });
      await database.query('CREATE DATABASE restore_probe');
      execFileSync('docker', ['exec', '-i', container, 'pg_restore', '-U', 'postgres', '-d', 'restore_probe',
        '--exit-on-error', '--no-owner'], { input: dump, timeout: 30_000 });
      const restored = new Pool({ ...config, database: 'restore_probe', user: 'fieldnotes_app', password: appPassword });
      try {
        assert.deepEqual((await restored.query('SELECT id, title, body, resolved, owner_id, created_at, version FROM field_notes.note ORDER BY id')).rows,
          expectedRows.rows, 'Dump/restore must preserve all note data and role read grants.');
        assert.deepEqual((await restored.query('SELECT * FROM field_notes.note_request ORDER BY owner_id, request_key')).rows,
          expectedRequests.rows, 'Restore must preserve active retry keys and role grants.');
        assert.deepEqual((await restored.query('SELECT version, checksum FROM field_notes.schema_migrations ORDER BY version')).rows,
          expectedHistory.rows, 'Restore must preserve immutable migration history.');
        await assert.rejects(restored.query('DELETE FROM field_notes.schema_migrations'), /permission denied/);
      } finally {
        await restored.end();
      }
    });
    await t.test('executes the independent workshop SQL exercises', async () => {
      for (const file of ['01-inspect.sql', '02-create-and-seed.sql', '03-transactions.sql', '04-analytics.sql']) {
        await database.query(await readFile(`sql/${file}`, 'utf8'));
      }
      const checks = await database.query(await readFile('sql/03-transactions.sql', 'utf8'));
      const finalResult = Array.isArray(checks) ? checks.at(-1) : checks;
      assert.ok(finalResult?.rows.length);
      for (const name of ['three_seed_records', 'one_resolved_record', 'two_open_records', 'rollback_preserved_titles']) {
        assert.equal(finalResult.rows[0][name], true, name);
      }
      await database.query(await readFile('sql/90-cleanup.sql', 'utf8'));
    });
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    if (appPool) await appPool.end();
    if (admin) await admin.end();
    docker(['rm', '--force', container]);
  }
});
