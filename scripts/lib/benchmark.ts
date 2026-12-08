import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { Pool } from 'pg';
import { loadMigrations, migrate } from '../../src/api/migrations.js';
import { listNotes, type NoteFilters } from '../../src/api/notes.js';

if (process.env.LAB_BENCHMARK_APPROVED !== 'true') {
  throw new Error('Set LAB_BENCHMARK_APPROVED=true to create and remove one local disposable PostgreSQL container. No external database is supported.');
}
function integer(name: string, fallback: number, min: number, max: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be ${min}-${max}.`);
  return value;
}
const rows = integer('LAB_BENCHMARK_ROWS', 25_000, 1000, 100_000);
const samples = integer('LAB_BENCHMARK_SAMPLES', 40, 5, 200);
const container = `fieldnotes-benchmark-${randomUUID()}`;
const password = randomBytes(24).toString('hex');
const appPassword = randomBytes(24).toString('hex');
const docker = (args: string[], env = process.env) =>
  execFileSync('docker', args, { encoding: 'utf8', env, timeout: 180_000 }).trim();
let admin: Pool | undefined;
let application: Pool | undefined;
let started = false;
try {
  docker(['run', '--detach', '--rm', '--name', container, '--env', 'POSTGRES_PASSWORD',
    '--publish', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql/data', 'postgres:17-alpine'],
  { ...process.env, POSTGRES_PASSWORD: password });
  started = true;
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    if (spawnSync('docker', ['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'],
      { timeout: 5000 }).status === 0) { ready = true; break; }
    await delay(1000);
  }
  if (!ready) throw new Error('Disposable benchmark database did not become ready.');
  const port = Number(docker(['port', container, '5432/tcp']).split(':').at(-1));
  const config = { host: '127.0.0.1', port, user: 'postgres', password, database: 'postgres' };
  admin = new Pool(config);
  const client = await admin.connect();
  try { await migrate(client, await loadMigrations(), 'apply', appPassword); } finally { client.release(); }
  await admin.query(`INSERT INTO field_notes.note (id, owner_id, title, body, resolved, created_at)
    SELECT md5('benchmark:' || n)::uuid, CASE WHEN n % 5 = 0 THEN 'other-fixture' ELSE 'benchmark-fixture' END,
      'Synthetic observation ' || n, CASE WHEN n % 9999 = 0 THEN 'rare-needle' ELSE 'Synthetic details' END,
      n % 3 = 0, '2026-01-01'::timestamptz + n * interval '1 microsecond'
    FROM generate_series(1, $1::integer) AS n`, [rows]);
  await admin.query('ANALYZE field_notes.note');
  application = new Pool({ ...config, user: 'fieldnotes_app', password: appPassword });
  const all: NoteFilters = { q: '', status: 'all' };
  const first = await listNotes(application, 'benchmark-fixture', all);
  if (!first.nextCursor) throw new Error('Benchmark fixture must cover multiple pages.');
  const scenarios: { name: string; filters: NoteFilters; cursor?: string }[] = [
    { name: 'first page', filters: all },
    { name: 'next page', filters: all, cursor: first.nextCursor },
    { name: 'open filter', filters: { q: '', status: 'open' } },
    { name: 'resolved filter', filters: { q: '', status: 'resolved' } },
    { name: 'common search', filters: { q: 'observation', status: 'all' } },
    { name: 'rare details search', filters: { q: 'rare-needle', status: 'all' } },
    { name: 'no-match search', filters: { q: 'absent-needle', status: 'all' } },
  ];
  const measurements = [];
  for (const scenario of scenarios) {
    const read = () => listNotes(application!, 'benchmark-fixture', scenario.filters, scenario.cursor);
    for (let warmup = 0; warmup < 5; warmup++) await read();
    const times: number[] = [];
    for (let sample = 0; sample < samples; sample++) {
      const start = performance.now();
      await read();
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    const percentile = (fraction: number) => Number(times[Math.ceil(times.length * fraction) - 1].toFixed(3));
    measurements.push({ scenario: scenario.name, samples, p50Ms: percentile(0.5), p95Ms: percentile(0.95),
      minMs: times[0], maxMs: times.at(-1) });
  }
  console.log(JSON.stringify({
    measuredAt: new Date().toISOString(), node: process.version, platform: process.platform,
    postgres: (await admin.query('SHOW server_version')).rows[0].server_version,
    syntheticRows: rows, ownerRows: (await admin.query("SELECT count(*)::int AS n FROM field_notes.note WHERE owner_id = 'benchmark-fixture'")).rows[0].n,
    scope: 'Sequential warm application-role list queries over loopback; excludes HTTP, auth, cloud networking and concurrent load. No pass/fail latency threshold.',
    indexes: (await admin.query("SELECT indexdef FROM pg_indexes WHERE schemaname = 'field_notes' AND tablename = 'note' ORDER BY indexname")).rows,
    measurements,
  }, null, 2));
} finally {
  if (application) await application.end();
  if (admin) await admin.end();
  if (started) docker(['rm', '--force', container]);
}
