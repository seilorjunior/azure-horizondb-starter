import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { preflight } from '../scripts/lib/preflight.mjs';
import { settings } from './hook-contract.ts';

function fixture() {
  const generation = {
    computeGeneration: 1,
    supportedComputeModels: [{ type: 'Provisioned', supportedComputeSizes: [{ vCores: 2 }] }],
  };
  const catalog = { properties: {
    clusterCapabilities: { supportedPostgreSqlVersions: [{ name: '17' }] },
    poolCapabilities: { supportedProcessors: [{ name: 'AMD', supportedGenerations: [generation] }] },
  } };
  const capabilities: { value: unknown[]; nextLink?: string } = { value: [catalog] };
  const providers = ['Microsoft.HorizonDB', 'Microsoft.App', 'Microsoft.Network', 'Microsoft.ManagedIdentity',
    'Microsoft.ContainerRegistry', 'Microsoft.OperationalInsights']
    .map(namespace => ({ namespace, registrationState: 'Registered' }));
  const permissions = { value: [{ actions: ['*'], notActions: [] as string[] }] };
  const group = { location: settings.AZURE_LOCATION, tags: { 'azd-env-name': settings.AZURE_ENV_NAME } };
  const calls: string[][] = [];
  const execute = (args: string[]): unknown => {
    calls.push(args);
    if (args[0] === 'account') return { id: settings.AZURE_SUBSCRIPTION_ID, state: 'Enabled' };
    if (args[0] === 'provider') return providers;
    if (args[0] === 'group') return args[1] === 'exists' ? true : group;
    if (args.at(-1)?.includes('/permissions?')) return permissions;
    if (args.at(-1)?.includes('/capabilities?')) return capabilities;
    throw new Error('Unexpected CLI call');
  };
  return { execute, catalog, capabilities, providers, permissions, group, calls };
}

test('preflight verifies context, providers, ownership, effective actions and advertised capabilities read-only', () => {
  const f = fixture();
  assert.match(preflight(f.execute, settings), /preflight passed/);
  assert.ok(f.calls.every(args => ['account', 'provider', 'group', 'rest'].includes(args[0])));
  assert.ok(f.calls.filter(args => args[0] !== 'account')
    .every(args => args.includes(settings.AZURE_SUBSCRIPTION_ID)));
  assert.ok(f.calls.some(args => args.at(-1)?.includes('/capabilities?')));
  assert.ok(f.calls.every(args => !args.some(arg => arg.includes('/capabilities/default'))));
});

test('preflight accepts the live flat regional list shape without weakening generation checks', () => {
  const f = fixture();
  f.capabilities.value = [{ location: settings.AZURE_LOCATION, ...f.catalog.properties }];
  assert.match(preflight(f.execute, settings), /preflight passed/);
  f.catalog.properties.poolCapabilities.supportedProcessors[0].supportedGenerations[0].computeGeneration = 2;
  assert.throws(() => preflight(f.execute, settings), /requested AMD generation/);
});

test('preflight rejects missing, ambiguous, incomplete and wrong-region capability lists', () => {
  const f = fixture();
  for (const entries of [
    [],
    [f.catalog, f.catalog],
    [null],
    [{ ...f.catalog.properties }],
    [{ location: 'another-region', ...f.catalog.properties }],
    [{ location: 'another-region', ...f.catalog }],
    [{ location: settings.AZURE_LOCATION, properties: null }],
  ]) {
    f.capabilities.value = entries;
    assert.throws(() => preflight(f.execute, settings));
  }
  f.capabilities.value = [f.catalog];
  f.capabilities.nextLink = 'https://management.azure.com/more';
  assert.throws(() => preflight(f.execute, settings), /one complete regional/);
});

test('preflight blocks wrong context, missing providers, RG conflicts, permission exclusions and unsupported generations', () => {
  for (const alter of [
    (f: ReturnType<typeof fixture>) => { f.providers[0].registrationState = 'NotRegistered'; },
    (f: ReturnType<typeof fixture>) => { f.group.tags['azd-env-name'] = 'another-environment'; },
    (f: ReturnType<typeof fixture>) => { f.permissions.value[0].notActions = ['Microsoft.Authorization/*']; },
    (f: ReturnType<typeof fixture>) => {
      f.catalog.properties.poolCapabilities.supportedProcessors[0].supportedGenerations[0].computeGeneration = 2;
    },
    (f: ReturnType<typeof fixture>) => {
      f.catalog.properties.poolCapabilities.supportedProcessors[0].supportedGenerations[0]
        .supportedComputeModels[0].supportedComputeSizes[0].vCores = 4;
    },
    (f: ReturnType<typeof fixture>) => { f.catalog.properties.clusterCapabilities.supportedPostgreSqlVersions = []; },
  ]) {
    const f = fixture();
    alter(f);
    assert.throws(() => preflight(f.execute, settings));
  }
  const f = fixture();
  assert.throws(() => preflight(f.execute, { ...settings, AZURE_SUBSCRIPTION_ID: settings.LAB_TENANT_ID }), /select/);
  assert.throws(() => preflight(() => ({ unexpected: true }), settings));
  assert.throws(() => preflight(f.execute, { ...settings, AZURE_ENV_NAME: 'x&whoami' }), /requires/);
  assert.throws(() => preflight(() => { throw new Error('CLI denied'); }, settings), /CLI denied/);
});

test('preflight CLI projects large provider metadata through the platform shim without live Azure access', () => {
  const directory = mkdtempSync(join(tmpdir(), 'fieldnotes-preflight-'));
  try {
    const f = fixture();
    const responses = {
      account: { id: settings.AZURE_SUBSCRIPTION_ID, state: 'Enabled' },
      provider: f.providers,
      permissions: f.permissions,
      capabilities: f.capabilities,
    };
    const mock = join(directory, 'azure-fixture.cjs');
    writeFileSync(mock, `
      const responses = ${JSON.stringify(responses)};
      const args = process.argv.slice(2);
      if (args[0] === 'provider' && !args.includes('--query')) {
        for (const provider of responses.provider) provider.resourceTypes = 'x'.repeat(300_000);
      }
      if (args[0] === 'group') {
        process.stdout.write(JSON.stringify(args[1] === 'exists' ? false : null));
      } else {
        const key = args[0] === 'rest'
          ? args.some(arg => arg.includes('/permissions?')) ? 'permissions' : 'capabilities'
          : args[0];
        if (!(key in responses)) process.exit(90);
        process.stdout.write(JSON.stringify(responses[key]));
      }`);
    const shim = join(directory, process.platform === 'win32' ? 'az.cmd' : 'az');
    writeFileSync(shim, process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "${mock}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${mock}" "$@"\n`);
    if (process.platform !== 'win32') chmodSync(shim, 0o700);
    const parentEnv = Object.fromEntries(Object.entries(process.env)
      .filter(([name]) => name.toLowerCase() !== 'path'));
    const result = spawnSync(process.execPath, [resolve('scripts', 'lib', 'preflight.mjs')], {
      encoding: 'utf8', timeout: 30_000,
      env: {
        ...parentEnv, ...settings, PATH: `${directory}${delimiter}${process.env.PATH}`,
        AZURE_CONFIG_DIR: directory,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Read-only preflight passed/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
