import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { hookContract, settings } from './hook-contract.ts';

const bash = process.env.BASH_EXECUTABLE ?? (process.platform === 'win32'
  ? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe') : 'bash');

function runHook(file: string, mocks = '', overrides: Record<string, string> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'fieldnotes-bash-'));
  const log = join(directory, 'calls.log');
  try {
    const result = spawnSync(bash, ['--noprofile', '--norc', '-c', `
      : > "$HOOK_TEST_LOG"
      log_call() { printf '%s\\n' "$*" >> "$HOOK_TEST_LOG"; }
      az() { printf '%s\\n' 'Unexpected Azure CLI call' >&2; return 90; }
      azd() { log_call "env:$*"; }
      sleep() { :; }
      node() {
        if [[ "$1" == *preflight.mjs ]]; then printf '%s\\n' PREFLIGHT; else command node "$@"; fi
      }
      ${mocks}
      source "$HOOK_TEST_SCRIPT"
    `], {
      encoding: 'utf8',
      env: {
        ...process.env, ...settings, ...overrides,
        HOOK_TEST_SCRIPT: resolve('scripts', 'bash', file).replaceAll('\\', '/'),
        HOOK_TEST_LOG: log.replaceAll('\\', '/'),
        HOOK_TEST_COUNTER: join(directory, 'counter').replaceAll('\\', '/'),
      },
      timeout: 30_000,
    });
    assert.ifError(result.error);
    return { ...result, calls: readFileSync(log, 'utf8') };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

hookContract('Bash', 'sh', runHook);

test('Bash: preflight failure blocks provisioning', () => {
  const result = runHook('preprovision.sh', 'node() { return 1; }');
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stdout, /Approved environment/);
});

test('Bash: discovery saves only the unique cluster endpoint, not a pool endpoint', () => {
  const result = runHook('postprovision.sh', `
    az() {
      printf '%s' '{"value":[
        {"properties":{"scope":"Pool","fullyQualifiedDomainName":"reader.invalid"}},
        {"properties":{"scope":"Cluster","fullyQualifiedDomainName":"writer.invalid"}}]}'
    }
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.calls.trim(), 'env:env set LAB_DB_HOST writer.invalid');
});

test('Bash: ambiguous endpoints or Azure CLI failure cannot save a guessed hostname', () => {
  for (const mock of [
    `az() { printf '%s' '{"value":[
      {"properties":{"scope":"Cluster","fullyQualifiedDomainName":"a.invalid"}},
      {"properties":{"scope":"Cluster","fullyQualifiedDomainName":"b.invalid"}}]}'; }`,
    `az() { printf '%s' 'Endpoint discovery denied' >&2; return 42; }`,
  ]) {
    const result = runHook('postprovision.sh', mock);
    assert.notEqual(result.status, 0);
    assert.equal(result.calls, '');
  }
});

const migrationMock = (status: 'Succeeded' | 'Failed', failDelete = false) => `
  az() {
    log_call "$*"
    case "$1 $2 $3" in
      'deployment group create') log_call "MODE:$LAB_MIGRATION_MODE"; return ;;
      'containerapp job start') printf '%s\\n' 'execution-test' ;;
      'containerapp job execution')
        if [[ ! -f "$HOOK_TEST_COUNTER" ]]; then
          : > "$HOOK_TEST_COUNTER"
          printf '%s\\n' 'Running'
        else
          printf '%s\\n' '${status}'
        fi
        ;;
      'containerapp job delete') return ${failDelete ? 42 : 0} ;;
      *) return 90 ;;
    esac
  }
`;

test('Bash: migration waits for success and removes the job', () => {
  const result = runHook('migrate.sh', migrationMock('Succeeded'));
  assert.equal(result.status, 0, result.stderr);
  assert.equal((result.calls.match(/containerapp job execution show/g) ?? []).length, 2);
  assert.ok(result.calls.indexOf('containerapp job delete') > result.calls.indexOf('containerapp job execution show'));
  assert.match(result.calls, /MODE:apply/);
  assert.doesNotMatch(result.calls, /env:env set/);
});

test('Bash: migration or job cleanup failures never record successful completion', () => {
  for (const [status, failDelete] of [['Failed', false], ['Succeeded', true]] as const) {
    const result = runHook('migrate.sh', migrationMock(status, failDelete));
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.calls, /env:env set/);
    if (status === 'Failed') {
      assert.match(result.stderr, /application deployment is blocked/);
      assert.doesNotMatch(result.calls, /containerapp job delete/);
    }
  }
});

test('Bash: redeploy always checks database history using app credentials without an admin secret', () => {
  const skipped = runHook('migrate.sh', migrationMock('Succeeded'), {
    LAB_MIGRATED_CLUSTER_ID: settings.LAB_CLUSTER_ID, LAB_ADMIN_PASSWORD: '',
  });
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.calls, /MODE:check/);
  assert.match(skipped.calls, /containerapp job start/);
  const forced = runHook('migrate.sh', migrationMock('Succeeded'), {
    LAB_MIGRATED_CLUSTER_ID: settings.LAB_CLUSTER_ID, LAB_RUN_MIGRATION: 'true',
  });
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(forced.calls, /containerapp job start/);
});

test('Bash: health verification retries HTTP failures and requires readiness, not just liveness', () => {
  const result = runHook('verify.sh', `
    curl() {
      local url="\${!#}"
      log_call "$url"
      if [[ "$url" == */health/live ]]; then printf 200; else printf 503; fi
    }
  `, { APP_URL: 'https://app.example.invalid' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /health\/ready did not return HTTP 200/);
  assert.equal((result.calls.match(/health\/ready/g) ?? []).length, 20);
});

test('Bash: successful health checks include the frontend and reject transport failures', () => {
  const success = runHook('verify.sh', `
    curl() { log_call "\${!#}"; printf 200; }
  `, { APP_URL: 'https://app.example.invalid/' });
  assert.equal(success.status, 0, success.stderr);
  assert.deepEqual(success.calls.trim().split('\n'), [
    'https://app.example.invalid/health/live',
    'https://app.example.invalid/health/ready',
    'https://app.example.invalid/',
  ]);
  const failure = runHook('verify.sh', `
    curl() { printf '%s\\n' 'TLS verification failed' >&2; return 60; }
  `, { APP_URL: 'https://app.example.invalid' });
  assert.notEqual(failure.status, 0);
  assert.doesNotMatch(failure.stdout, /Application ready/);
});
