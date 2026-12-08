import { Pool } from 'pg';
import { databaseConfig, required } from './config.js';
import { loadMigrations, migrate, migrationFailure } from './migrations.js';
import { logEvent } from './telemetry.js';

let pool: Pool | undefined;
let stage: 'configuration' | 'connect' = 'configuration';
try {
  const mode = process.env.MIGRATION_MODE ?? 'apply';
  if (mode !== 'apply' && mode !== 'check') throw new Error('Invalid MIGRATION_MODE.');
  pool = new Pool(databaseConfig());
  const appPassword = mode === 'apply' ? required('APP_DB_PASSWORD') : undefined;
  const migrations = await loadMigrations();
  stage = 'connect';
  const client = await pool.connect();
  try {
    const count = await migrate(client, migrations, mode, appPassword);
    logEvent({ event: 'migration_completed', mode, applied: count, version: migrations.at(-1)?.version });
  } finally {
    client.release();
  }
} catch (error) {
  logEvent({
    event: 'migration_failed', ...migrationFailure(error, stage),
  }, 'error');
  process.exitCode = 1;
} finally {
  await pool?.end();
}
