import { Pool } from 'pg';
import { databaseConfig, required } from './config.js';
import { loadMigrations, migrate } from './migrations.js';
import { databaseErrorCode, logEvent } from './telemetry.js';

const pool = new Pool(databaseConfig());
try {
  const mode = process.env.MIGRATION_MODE ?? 'apply';
  if (mode !== 'apply' && mode !== 'check') throw new Error('Invalid MIGRATION_MODE.');
  const migrations = await loadMigrations();
  const client = await pool.connect();
  try {
    const count = await migrate(client, migrations, mode, mode === 'apply' ? required('APP_DB_PASSWORD') : undefined);
    logEvent({ event: 'migration_completed', mode, applied: count, version: migrations.at(-1)?.version });
  } finally {
    client.release();
  }
} catch (error) {
  logEvent({
    event: 'migration_failed', code: databaseErrorCode(error),
    action: 'Inspect the ledger and immutable migration files; apply pending migrations with administrator credentials.',
  }, 'error');
  process.exitCode = 1;
} finally {
  await pool.end();
}
