import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from 'pg';
import { loadMigrations, migrate, MigrationError, migrationFailure } from '../src/api/migrations.ts';

test('migration diagnostics classify failures without exposing SQL, credentials, paths or arbitrary driver fields', () => {
  for (const [code, category] of [
    ['42601', 'schema_or_sql'], ['23505', 'constraint'], ['28P01', 'credentials_or_grants'],
    ['ENOTFOUND', 'connectivity'], ['57014', 'timeout_or_lock'],
    ['MIGRATION_HISTORY_MISMATCH', 'history_mismatch'], ['MIGRATION_PENDING', 'pending_migrations'],
  ]) {
    const cause = Object.assign(new Error('password=must-not-leak; SELECT private_data'), {
      code, detail: 'must-not-leak', query: 'must-not-leak',
    });
    const fields = migrationFailure(new MigrationError('apply', '002_notes.sql', cause));
    assert.equal(fields.stage, 'apply');
    assert.equal(fields.version, '002_notes.sql');
    assert.equal(fields.code, code);
    assert.equal(fields.category, category);
    assert.doesNotMatch(JSON.stringify(fields), /must-not-leak|private_data|SELECT/);
  }
  const unsafe = migrationFailure(new MigrationError('history', '../../must-not-leak.sql',
    { code: 'must-not-leak' }));
  assert.equal(unsafe.version, undefined);
  assert.equal(unsafe.code, 'unclassified');
  assert.doesNotMatch(JSON.stringify(unsafe), /must-not-leak/);
  const rollback = migrationFailure(new MigrationError('apply', '002_notes.sql',
    { code: '42601' }, Object.assign(new Error('must-not-leak'), { code: 'ECONNREFUSED' })));
  assert.equal(rollback.stage, 'apply');
  assert.equal(rollback.code, '42601');
  assert.equal(rollback.rollbackCode, 'ECONNREFUSED');
  assert.doesNotMatch(JSON.stringify(rollback), /must-not-leak/);
});

test('manifest errors identify their stage and do not expose the supplied directory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fieldnotes-migrations-'));
  try {
    await writeFile(join(directory, '001_first.sql'), 'SELECT 1');
    await writeFile(join(directory, '001_duplicate.sql'), 'SELECT 2');
    await assert.rejects(loadMigrations(directory), error => {
      const fields = migrationFailure(error);
      assert.equal(fields.stage, 'manifest');
      assert.equal(fields.category, 'invalid_manifest');
      assert.equal(fields.code, 'MIGRATION_MANIFEST_INVALID');
      assert.ok(!JSON.stringify(fields).includes(directory));
      return true;
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a failed transaction start reports its stage without attempting rollback', async () => {
  const client = Object.assign(new Client(), { release() {} });
  let queries = 0;
  client.query = () => {
    queries++;
    return Promise.reject(Object.assign(new Error('private connection string'), { code: 'ECONNREFUSED' }));
  };
  await assert.rejects(migrate(client, [], 'check'), error => {
    assert.equal(migrationFailure(error).stage, 'begin');
    assert.equal(migrationFailure(error).category, 'connectivity');
    return true;
  });
  assert.equal(queries, 1);
});

test('the migration CLI reports configuration failures as redacted structured events', () => {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/api/migrate.ts'], {
    env: { ...process.env, PGHOST: '', PGPASSWORD: 'must-not-leak', MIGRATION_MODE: 'apply' },
    encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  const event = JSON.parse(result.stderr);
  assert.equal(event.event, 'migration_failed');
  assert.equal(event.stage, 'configuration');
  assert.equal(event.category, 'configuration');
  assert.doesNotMatch(result.stderr, /must-not-leak|Missing required|at file:/);
});
