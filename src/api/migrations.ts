import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { PoolClient } from 'pg';

export interface Migration {
  version: string;
  checksum: string;
  sql: string;
}

export async function loadMigrations(directory = resolve('sql/migrations')): Promise<Migration[]> {
  const files = (await readdir(directory)).filter(file => file.endsWith('.sql')).sort();
  if (!files.length || files.some(file => !/^\d{3}_[a-z0-9_-]+\.sql$/.test(file))
    || new Set(files.map(file => file.slice(0, 3))).size !== files.length) {
    throw new Error('Migration files must have unique ordered NNN_name.sql versions.');
  }
  return Promise.all(files.map(async version => {
    const sql = (await readFile(resolve(directory, version), 'utf8')).replace(/\r\n/g, '\n');
    return { version, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  }));
}

export async function migrate(
  client: PoolClient,
  migrations: Migration[],
  mode: 'apply' | 'check',
  appPassword?: string,
): Promise<number> {
  await client.query('BEGIN');
  try {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('field-notes-migration'))");
    if (mode === 'apply') {
      await client.query(`CREATE SCHEMA IF NOT EXISTS field_notes;
        CREATE TABLE IF NOT EXISTS field_notes.schema_migrations (
          version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
        )`);
    }
    const applied = await client.query<{ version: string; checksum: string }>(
      'SELECT version, checksum FROM field_notes.schema_migrations ORDER BY version',
    );
    for (const [index, row] of applied.rows.entries()) {
      if (migrations[index]?.version !== row.version || migrations[index]?.checksum !== row.checksum) {
        throw Object.assign(new Error(`Migration history mismatch at ${row.version}; applied migrations are immutable.`),
          { code: 'MIGRATION_HISTORY_MISMATCH' });
      }
    }
    const pending = migrations.slice(applied.rows.length);
    if (mode === 'check' && pending.length) {
      throw Object.assign(new Error('Database migrations are pending; deploy with the bootstrap administrator password.'),
        { code: 'MIGRATION_PENDING' });
    }
    for (const migration of pending) {
      await client.query(migration.sql);
      await client.query('INSERT INTO field_notes.schema_migrations (version, checksum) VALUES ($1, $2)',
        [migration.version, migration.checksum]);
    }
    if (mode === 'apply') {
      if (!appPassword) throw new Error('Application database password is required for migration.');
      const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', ['fieldnotes_app']);
      // Utility statements cannot bind role identifiers or passwords.
      const command = exists.rowCount ? 'ALTER ROLE %I PASSWORD %L' : 'CREATE ROLE %I LOGIN PASSWORD %L';
      const { rows } = await client.query<{ command: string }>(
        'SELECT format($1::text, $2::text, $3::text) AS command', [command, 'fieldnotes_app', appPassword],
      );
      await client.query(rows[0].command);
      await client.query(`GRANT CONNECT ON DATABASE postgres TO fieldnotes_app;
        GRANT USAGE ON SCHEMA field_notes TO fieldnotes_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON field_notes.note TO fieldnotes_app;
        GRANT SELECT ON field_notes.schema_migrations TO fieldnotes_app`);
    }
    await client.query('COMMIT');
    return pending.length;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
