import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { PoolClient } from 'pg';
import { databaseErrorCode } from './telemetry.js';

export interface Migration {
  version: string;
  checksum: string;
  sql: string;
}

type MigrationStage = 'configuration' | 'manifest' | 'connect' | 'begin' | 'lock' | 'bootstrap'
  | 'history' | 'apply' | 'record' | 'role' | 'commit' | 'rollback';
const versionPattern = /^\d{3}_[a-z0-9_-]+\.sql$/;

export class MigrationError extends Error {
  constructor(
    readonly stage: MigrationStage,
    readonly version: string | undefined,
    cause: unknown,
    readonly rollbackError?: unknown,
  ) {
    super(cause instanceof Error ? cause.message : 'Migration failed.', { cause });
    this.name = 'MigrationError';
  }
}

function safeMigrationCode(error: unknown): string {
  const rawCode = databaseErrorCode(error);
  return /^[0-9A-Z]{5}$/.test(rawCode)
    || ['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOENT', 'MIGRATION_HISTORY_MISMATCH',
      'MIGRATION_PENDING', 'MIGRATION_MANIFEST_INVALID'].includes(rawCode) ? rawCode : 'unclassified';
}

export function migrationFailure(error: unknown, fallbackStage: MigrationStage = 'configuration') {
  const stage = error instanceof MigrationError ? error.stage : fallbackStage;
  const version = error instanceof MigrationError && error.version && versionPattern.test(error.version)
    ? error.version : undefined;
  const code = safeMigrationCode(error instanceof MigrationError ? error.cause : error);
  const rollbackCode = error instanceof MigrationError && error.rollbackError !== undefined
    ? safeMigrationCode(error.rollbackError) : undefined;
  let category = 'unexpected_failure';
  let action = 'Inspect the failed migration stage and database availability; do not modify applied SQL or history.';
  if (code === 'MIGRATION_HISTORY_MISMATCH') {
    category = 'history_mismatch';
    action = 'Compare the image manifest with applied versions/checksums; restore the correct immutable migration files.';
  } else if (code === 'MIGRATION_PENDING') {
    category = 'pending_migrations';
    action = 'Apply pending migrations with administrator credentials before deploying this image.';
  } else if (stage === 'manifest') {
    category = 'invalid_manifest';
    action = 'Check the SQL directory and unique NNN_name.sql filenames in the image.';
  } else if (stage === 'configuration') {
    category = 'configuration';
    action = 'Check migration mode, required PG variables and the application password for apply mode.';
  } else if (['28P01', '28000', '42501'].includes(code)) {
    category = 'credentials_or_grants';
    action = 'Check the migration credentials, application role password and database grants.';
  } else if (['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', '08001', '08006'].includes(code)) {
    category = 'connectivity';
    action = 'Check private DNS, endpoint approval and database connectivity.';
  } else if (['57014', '55P03', '40P01'].includes(code)) {
    category = 'timeout_or_lock';
    action = 'Inspect query timeouts and competing transactions before retrying the migration.';
  } else if (code.startsWith('42') || code === '3F000') {
    category = 'schema_or_sql';
    action = 'Inspect the named migration and expected schema; never edit an already applied migration.';
  } else if (code.startsWith('23')) {
    category = 'constraint';
    action = 'Inspect existing data against the named migration constraints before retrying.';
  }
  return { stage, version, code, category, action, rollbackCode };
}

export async function loadMigrations(directory = resolve('sql/migrations')): Promise<Migration[]> {
  let version: string | undefined;
  try {
    const files = (await readdir(directory)).filter(file => file.endsWith('.sql')).sort();
    if (!files.length || files.some(file => !versionPattern.test(file))
      || new Set(files.map(file => file.slice(0, 3))).size !== files.length) {
      throw Object.assign(new Error('Migration files must have unique ordered NNN_name.sql versions.'),
        { code: 'MIGRATION_MANIFEST_INVALID' });
    }
    const migrations: Migration[] = [];
    for (version of files) {
      const sql = (await readFile(resolve(directory, version), 'utf8')).replace(/\r\n/g, '\n');
      migrations.push({ version, sql, checksum: createHash('sha256').update(sql).digest('hex') });
    }
    return migrations;
  } catch (error) {
    throw new MigrationError('manifest', version, error);
  }
}

export async function migrate(
  client: PoolClient,
  migrations: Migration[],
  mode: 'apply' | 'check',
  appPassword?: string,
): Promise<number> {
  let stage: MigrationStage = 'begin';
  let version: string | undefined;
  let began = false;
  try {
    await client.query('BEGIN');
    began = true;
    stage = 'lock';
    await client.query("SELECT pg_advisory_xact_lock(hashtext('field-notes-migration'))");
    if (mode === 'apply') {
      stage = 'bootstrap';
      await client.query(`CREATE SCHEMA IF NOT EXISTS field_notes;
        CREATE TABLE IF NOT EXISTS field_notes.schema_migrations (
          version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
        )`);
    }
    stage = 'history';
    const applied = await client.query<{ version: string; checksum: string }>(
      'SELECT version, checksum FROM field_notes.schema_migrations ORDER BY version',
    );
    for (const [index, row] of applied.rows.entries()) {
      version = row.version;
      if (migrations[index]?.version !== row.version || migrations[index]?.checksum !== row.checksum) {
        throw Object.assign(new Error(`Migration history mismatch at ${row.version}; applied migrations are immutable.`),
          { code: 'MIGRATION_HISTORY_MISMATCH' });
      }
    }
    const pending = migrations.slice(applied.rows.length);
    version = pending[0]?.version;
    if (mode === 'check' && pending.length) {
      throw Object.assign(new Error('Database migrations are pending; deploy with the bootstrap administrator password.'),
        { code: 'MIGRATION_PENDING' });
    }
    for (const migration of pending) {
      version = migration.version;
      stage = 'apply';
      await client.query(migration.sql);
      stage = 'record';
      await client.query('INSERT INTO field_notes.schema_migrations (version, checksum) VALUES ($1, $2)',
        [migration.version, migration.checksum]);
    }
    version = undefined;
    if (mode === 'apply') {
      stage = 'role';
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
      const requests = await client.query("SELECT to_regclass('field_notes.note_request') AS name");
      if (requests.rows[0].name) {
        await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON field_notes.note_request TO fieldnotes_app');
      }
    }
    stage = 'commit';
    await client.query('COMMIT');
    return pending.length;
  } catch (error) {
    if (began) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        throw new MigrationError(stage, version, error, rollbackError);
      }
    }
    throw new MigrationError(stage, version, error);
  }
}
