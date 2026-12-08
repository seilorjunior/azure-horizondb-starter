import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { hookContract, settings } from './hook-contract.ts';

function runHook(file: string, mocks: string, overrides: Record<string, string> = {}) {
  const path = resolve('scripts', 'ps1', file).replaceAll("'", "''");
  return spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $global:calls = [System.Collections.Generic.List[string]]::new()
    function az { throw 'Unexpected Azure CLI call' }
    function azd { $global:calls.Add(($args -join ' ')) }
    function Start-Sleep {}
    function node { Write-Output 'PREFLIGHT'; $global:LASTEXITCODE = 0 }
    ${mocks}
    try { & '${path}' }
    catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
    finally { $global:calls | ForEach-Object { Write-Output "CALL:$_" } }
  `], { encoding: 'utf8', env: { ...process.env, ...settings, ...overrides }, timeout: 30_000 });
}

hookContract('PowerShell', 'ps1', runHook);

test('PowerShell: preflight failure blocks provisioning', () => {
  const result = runHook('preprovision.ps1', 'function node { $global:LASTEXITCODE = 1 }');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /preflight failed/);
});

test('endpoint discovery refuses an ambiguous cluster endpoint', () => {
  const result = runHook('postprovision.ps1', `
    function az {
      '{"value":[{"properties":{"scope":"Cluster","fullyQualifiedDomainName":"a.invalid"}},
        {"properties":{"scope":"Cluster","fullyQualifiedDomainName":"b.invalid"}}]}'
    }
  `);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /exactly one/);
  assert.doesNotMatch(result.stdout, /CALL:env set/);
});

const migrationMock = (status: 'Succeeded' | 'Failed') => `
  $global:checks = 0
  function az {
    $global:calls.Add(($args -join ' '))
    if ($args[0] -eq 'deployment') { $global:calls.Add("MODE:$env:LAB_MIGRATION_MODE"); return }
    if ($args[2] -eq 'start') { return 'execution-test' }
    if ($args[2] -eq 'execution') {
      $global:checks++
      if ($global:checks -eq 1) { return 'Running' }
      return '${status}'
    }
    if ($args[2] -ne 'delete') { throw 'Unexpected command' }
  }
`;

test('migration waits for success before deleting the job', () => {
  const result = runHook('migrate.ps1', migrationMock('Succeeded'));
  assert.equal(result.status, 0, result.stderr);
  const calls = result.stdout;
  assert.equal((calls.match(/CALL:containerapp job execution show/g) ?? []).length, 2);
  assert.ok(calls.indexOf('CALL:containerapp job delete') > calls.indexOf('CALL:containerapp job execution show'));
  assert.match(calls, /MODE:apply/);
  assert.doesNotMatch(calls, /CALL:env set/);
});

test('failed migration blocks deployment and retains the job without recording success', () => {
  const result = runHook('migrate.ps1', migrationMock('Failed'));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /application deployment is blocked/);
  assert.doesNotMatch(result.stdout, /CALL:containerapp job delete|CALL:env set/);
});

test('ordinary redeploy checks the database using app credentials despite stale local markers', () => {
  const result = runHook('migrate.ps1', migrationMock('Succeeded'), {
    LAB_MIGRATED_CLUSTER_ID: settings.LAB_CLUSTER_ID, LAB_ADMIN_PASSWORD: '',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /MODE:check/);
  assert.match(result.stdout, /containerapp job start/);
});

test('deployment verification fails when liveness succeeds but database readiness does not', () => {
  const result = runHook('verify.ps1', `
    function Invoke-WebRequest {
      param($Uri, [switch] $SkipHttpErrorCheck, $TimeoutSec)
      $global:calls.Add($Uri)
      if ($Uri.EndsWith('/health/live')) { return @{ StatusCode = 200 } }
      return @{ StatusCode = 503 }
    }
  `, { APP_URL: 'https://app.example.invalid' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /health\/ready did not return HTTP 200/);
  assert.equal((result.stdout.match(/CALL:https:\/\/app.example.invalid\/health\/ready/g) ?? []).length, 20);
});
