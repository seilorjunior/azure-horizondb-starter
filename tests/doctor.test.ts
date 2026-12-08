import assert from 'node:assert/strict';
import test from 'node:test';
import { doctor } from '../scripts/lib/doctor.mjs';

function fixture() {
  const calls: string[][] = [];
  return {
    calls,
    dependencies: {
      version: '24.0.0', platform: 'linux' as const,
      env: {
        npm_execpath: '/npm-cli.js',
        ENTRA_TENANT_ID: '11111111-1111-4111-8111-111111111111',
        ENTRA_CLIENT_ID: '22222222-2222-4222-8222-222222222222',
      },
      portFree: async () => true,
      execute: (command: string, args: string[]) => {
        calls.push([command, ...args]);
        if (command === 'docker' && args[0] === 'info') return 'linux';
        if (command === 'pwsh') return '7.3.0';
        if (command === 'azd') return 'azd version 1.35.1';
        return 'available';
      },
    },
  };
}

test('doctor checks tools read-only without Azure account calls or printing configuration', async () => {
  const f = fixture();
  const checks = await doctor({ azure: true, tests: true }, f.dependencies);
  assert.ok(checks.every(check => check.status === 'PASS'));
  assert.ok(f.calls.every(call => !call.includes('login') && !call.includes('account') && !call.includes('up')));
  assert.doesNotMatch(JSON.stringify(checks), /11111111|22222222/);
});

test('doctor fails unsupported runtime, missing identity, busy ports and non-Linux Docker', async () => {
  const f = fixture();
  const checks = await doctor({}, { ...f.dependencies, version: '26.0.0', env: {},
    portFree: async () => false, execute: () => 'windows' });
  for (const name of ['Node', 'npm', 'Docker engine', 'Port 8080', 'Port 5173', 'ENTRA_TENANT_ID', 'ENTRA_CLIENT_ID']) {
    assert.equal(checks.find(check => check.name === name)?.status, 'FAIL', name);
  }
});

test('doctor reports missing shells as warnings locally and failures for the full suite', async () => {
  const f = fixture();
  const dependencies = { ...f.dependencies, execute: (command: string, args: string[]) => {
    if (command === 'pwsh' || command === 'bash') throw new Error('Sensitive tool diagnostics must not be printed');
    return f.dependencies.execute(command, args);
  } };
  const local = await doctor({}, dependencies);
  const tests = await doctor({ tests: true }, dependencies);
  assert.equal(local.find(check => check.name === 'Bash')?.status, 'WARN');
  assert.equal(tests.find(check => check.name === 'Bash')?.status, 'FAIL');
  assert.doesNotMatch(JSON.stringify(tests), /Sensitive/);
});

test('doctor enforces the minimum azd patch version and Node 22 minor version', async () => {
  const f = fixture();
  for (const [version, azd, expected] of [['22.11.0', '1.35.0', 'FAIL'], ['22.12.0', '1.35.1', 'PASS']]) {
    const checks = await doctor({ azure: true }, { ...f.dependencies, version,
      execute: (command, args) => command === 'azd' ? `azd version ${azd}` : f.dependencies.execute(command, args) });
    assert.equal(checks.find(check => check.name === 'Node')?.status, expected);
    assert.equal(checks.find(check => check.name === 'azd')?.status, expected);
  }
});
