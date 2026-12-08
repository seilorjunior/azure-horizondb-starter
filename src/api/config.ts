import { readFileSync } from 'node:fs';
import type { PoolConfig } from 'pg';

export function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export function databaseConfig(): PoolConfig {
  const host = required('PGHOST');
  const local = ['127.0.0.1', 'localhost', '::1'].includes(host);
  if (process.env.PGSSLMODE === 'disable' && !local) {
    throw new Error('TLS may only be disabled for loopback PostgreSQL.');
  }
  const config: PoolConfig = {
    host,
    port: Number(process.env.PGPORT || '5432'),
    database: required('PGDATABASE'),
    user: required('PGUSER'),
    password: required('PGPASSWORD'),
    ssl: local && process.env.PGSSLMODE === 'disable' ? false : {
      rejectUnauthorized: true,
      ...(process.env.PGSSLROOTCERT ? { ca: readFileSync(process.env.PGSSLROOTCERT, 'utf8') } : {}),
    },
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 15_000,
    application_name: 'field-notes-api',
  };
  if (!Number.isInteger(config.port) || config.port! < 1 || config.port! > 65535) {
    throw new Error('PGPORT must be a valid TCP port.');
  }
  return config;
}

export function authConfig() {
  const tenantId = required('ENTRA_TENANT_ID');
  const clientId = required('ENTRA_CLIENT_ID');
  const guid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (!guid.test(tenantId) || !guid.test(clientId)) {
    throw new Error('ENTRA_TENANT_ID and ENTRA_CLIENT_ID must be GUIDs.');
  }
  return { tenantId, clientId };
}
