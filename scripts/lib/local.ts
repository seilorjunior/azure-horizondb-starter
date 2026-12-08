import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const project = `fieldnotes-local-${randomUUID()}`;
const env = { ...process.env, COMPOSE_PROJECT_NAME: project,
  LOCAL_POSTGRES_PASSWORD: randomBytes(24).toString('hex'), LOCAL_POSTGRES_PORT: '0' };
const children: ChildProcess[] = [];
const docker = (args: string[]) => execFileSync('docker', args, {
  cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180_000,
}).trim();

async function available(port: number) {
  const probe = createServer();
  probe.listen(port, '127.0.0.1');
  await once(probe, 'listening');
  await new Promise<void>((done, reject) => probe.close(error => error ? reject(error) : done()));
}

async function main() {
  const guid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  for (const name of ['ENTRA_TENANT_ID', 'ENTRA_CLIENT_ID']) {
    if (!guid.test(process.env[name] ?? '')) throw new Error(`Set ${name} to the real Entra application GUID first.`);
  }
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error('Launch through npm run local (or a provided shell wrapper).');
  await available(8080);
  await available(5173);
  let provisioned = false;
  let stopping = false;
  let finish: () => void = () => {};
  const stopped = new Promise<void>(done => { finish = done; });
  const stop = () => { stopping = true; finish(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    // Mark ownership before startup so partially created Compose resources are cleaned too.
    provisioned = true;
    docker(['compose', 'up', '--detach', '--wait']);
    const database = docker(['compose', 'ps', '--quiet', 'postgres']);
    const binding = docker(['port', database, '5432/tcp']);
    const appPassword = randomBytes(24).toString('hex');
    const runtime: NodeJS.ProcessEnv = {
      ...process.env, PORT: '8080', PGHOST: '127.0.0.1', PGPORT: binding.split(':').at(-1),
      PGDATABASE: 'postgres', PGUSER: 'postgres', PGPASSWORD: env.LOCAL_POSTGRES_PASSWORD,
      PGSSLMODE: 'disable', APP_DB_PASSWORD: appPassword, MIGRATION_MODE: 'apply',
    };
    execFileSync(process.execPath, [npm, 'run', 'build'], { cwd: root, stdio: 'inherit' });
    execFileSync(process.execPath, ['dist/api/migrate.js'], { cwd: root, env: runtime, stdio: 'inherit' });
    runtime.PGUSER = 'fieldnotes_app';
    runtime.PGPASSWORD = appPassword;
    for (const name of ['APP_DB_PASSWORD', 'LOCAL_POSTGRES_PASSWORD', 'LAB_ADMIN_PASSWORD', 'LAB_APP_DB_PASSWORD']) {
      delete runtime[name];
    }
    if (stopping) return;
    for (const args of [
      ['dist/api/index.js'],
      [resolve(root, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', '5173', '--strictPort'],
    ]) {
      const child = spawn(process.execPath, args, { cwd: root, env: runtime, stdio: 'inherit' });
      children.push(child);
      child.once('error', error => { console.error(`Local service failed: ${error.message}`); process.exitCode = 1; stop(); });
      child.once('exit', () => {
        if (!stopping) { console.error('A local service exited unexpectedly.'); process.exitCode = 1; stop(); }
      });
    }
    let ready = false;
    for (let attempt = 0; attempt < 60 && !stopping; attempt++) {
      try {
        const api = await fetch('http://127.0.0.1:8080/health/ready', { signal: AbortSignal.timeout(1000) });
        const web = await fetch('http://127.0.0.1:5173', { signal: AbortSignal.timeout(1000) });
        if (api.ok && web.ok) { ready = true; break; }
      } catch (error) {
        if (attempt === 59) throw new Error('Local services did not become responsive.', { cause: error });
      }
      await delay(500);
    }
    if (!ready && !stopping) throw new Error('Local readiness did not return HTTP 200.');
    if (ready) console.log('Local lab ready at http://localhost:5173. Real Entra sign-in is required. Ctrl+C discards this session database.');
    if (process.argv.includes('--smoke')) {
      if (!ready) throw new Error('Local smoke startup was interrupted.');
      stop();
    }
    await stopped;
  } finally {
    stopping = true;
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const closed = once(child, 'close');
        child.kill('SIGTERM');
        await closed;
      }
    }
    if (provisioned) docker(['compose', 'down']);
    console.log(`Cleaned only disposable Compose project ${project}.`);
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Local lab failed.');
  process.exitCode = 1;
});
