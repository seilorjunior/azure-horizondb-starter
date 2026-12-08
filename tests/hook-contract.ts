import assert from 'node:assert/strict';
import test from 'node:test';

export const settings = {
  LAB_DEPLOY_APPROVED: 'true',
  AZURE_SUBSCRIPTION_ID: '11111111-1111-4111-8111-111111111111',
  AZURE_ENV_NAME: 'hook-test',
  AZURE_LOCATION: 'test-region',
  AZURE_RESOURCE_GROUP: 'rg-hook-test',
  LAB_PREFIX: 'hook-test',
  LAB_DB_GENERATION: '1',
  LAB_TENANT_ID: '22222222-2222-4222-8222-222222222222',
  LAB_CLIENT_ID: '33333333-3333-4333-8333-333333333333',
  LAB_APP_ORIGIN: 'https://app.example.invalid',
  LAB_CLUSTER_ID: '/subscriptions/test/resourceGroups/rg-hook-test/providers/Microsoft.HorizonDb/clusters/test',
  LAB_ENVIRONMENT_ID: '/test/environment',
  LAB_PULL_IDENTITY_ID: '/test/identity',
  AZURE_CONTAINER_REGISTRY_ENDPOINT: 'test.azurecr.io',
  SERVICE_APP_IMAGE_NAME: 'test.azurecr.io/app:test',
  LAB_DB_HOST: 'test.example.invalid',
  LAB_ADMIN_PASSWORD: 'Test-only-bootstrap-password1',
  LAB_APP_DB_PASSWORD: 'test-only-application-password',
};

interface HookResult { status: number | null; stderr: string; stdout: string }
type HookRunner = (file: string, mocks: string, overrides?: Record<string, string>) => HookResult;

export function hookContract(shell: string, extension: string, run: HookRunner) {
  test(`${shell}: provisioning and publishing require explicit approval`, () => {
    for (const hook of ['preprovision', 'prepublish']) {
      const rejected = run(`${hook}.${extension}`, '', { LAB_DEPLOY_APPROVED: 'false' });
      assert.notEqual(rejected.status, 0);
      assert.match(rejected.stderr, /LAB_DEPLOY_APPROVED=true/);
      const accepted = run(`${hook}.${extension}`, '');
      assert.equal(accepted.status, 0, accepted.stderr);
    }
  });
  test(`${shell}: invalid provisioning inputs fail before preflight`, () => {
    const invalid: Record<string, string>[] = [
      { LAB_PREFIX: 'Invalid_Prefix' }, { LAB_DB_GENERATION: '0' },
      { LAB_ADMIN_PASSWORD: settings.LAB_APP_DB_PASSWORD }, { LAB_APP_DB_PASSWORD: 'too-short' },
    ];
    for (const overrides of invalid) {
      const result = run(`preprovision.${extension}`, '', overrides);
      assert.notEqual(result.status, 0);
      assert.doesNotMatch(result.stdout, /PREFLIGHT/);
    }
  });
  test(`${shell}: provisioning does not require manually supplied Entra IDs`, () => {
    const result = run(`preprovision.${extension}`, '', { LAB_TENANT_ID: '', LAB_CLIENT_ID: '' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /PREFLIGHT/);
  });
  test(`${shell}: administrator complexity fails before preflight without disclosing passwords`, () => {
    for (const password of ['abcdef0123456789abcdef0123456789', 'ABCDEF0123456789ABCDEF0123456789', 'OnlyMixedCaseLetters', 'only-lowercase-and-symbols']) {
      const result = run(`preprovision.${extension}`, '', { LAB_ADMIN_PASSWORD: password });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /LAB_ADMIN_PASSWORD must contain at least three categories/);
      assert.doesNotMatch(result.stdout, /PREFLIGHT/);
      assert.ok(!`${result.stdout}${result.stderr}`.includes(password));
    }
  });
  test(`${shell}: administrator passwords need three categories, not all four`, () => {
    for (const password of ['lowercase-password1', 'UPPERCASE-PASSWORD1', 'MixedCaseLetters12345', 'MixedCaseLetters!!']) {
      const result = run(`preprovision.${extension}`, '', { LAB_ADMIN_PASSWORD: password });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /PREFLIGHT/);
    }
  });
  test(`${shell}: deployed origin must match the Bicep-managed SPA origin`, () => {
    const result = run(`verify.${extension}`, '', {
      APP_URL: 'https://different.example.invalid',
      LAB_APP_ORIGIN: 'https://app.example.invalid',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Bicep-managed Entra SPA origin/);
  });
}
