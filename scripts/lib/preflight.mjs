import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** @param {unknown} value @returns {Record<string, unknown>} */
function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Unrecognized Azure response.');
  return /** @type {Record<string, unknown>} */ (value);
}
/** @param {unknown} value @returns {unknown[]} */
function array(value) {
  if (!Array.isArray(value)) throw new Error('Expected an Azure collection.');
  return value;
}
/** @param {string[]} args @returns {unknown} */
function azure(args) {
  // All arguments are fixed or validated before reaching the Windows CLI shim.
  const command = process.platform === 'win32' ? 'az.cmd' : 'az';
  return JSON.parse(execFileSync(command, [...args, '--output', 'json', '--only-show-errors'], {
    encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'],
  }));
}

/**
 * Read-only checks; advertised SKU support is not a capacity or policy guarantee.
 * @param {(args: string[]) => unknown} execute
 * @param {NodeJS.ProcessEnv} env
 */
export function preflight(execute = azure, env = process.env) {
  const subscription = env.AZURE_SUBSCRIPTION_ID ?? '';
  const location = env.AZURE_LOCATION ?? '';
  const environment = env.AZURE_ENV_NAME ?? '';
  const generation = env.LAB_DB_GENERATION ?? '';
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(subscription)
    || !/^[a-z0-9-]+$/.test(location) || !/^[a-z][a-z0-9-]{2,31}$/.test(environment)
    || !/^[1-9]\d*$/.test(generation)) {
    throw new Error('Preflight requires a subscription GUID, region, lowercase environment name (3-32), and generation.');
  }
  const account = object(execute(['account', 'show']));
  if (account.id !== subscription || account.state !== 'Enabled') {
    throw new Error('Azure CLI must select the approved, enabled AZURE_SUBSCRIPTION_ID.');
  }
  const scope = `/subscriptions/${subscription}`;
  const rest = (/** @type {string} */ path) =>
    execute(['rest', '--method', 'get', '--subscription', subscription, '--url', `https://management.azure.com${path}`]);
  const providers = array(execute(['provider', 'list', '--subscription', subscription,
    '--query', '[].{namespace:namespace,registrationState:registrationState}']));
  for (const name of ['Microsoft.HorizonDb', 'Microsoft.App', 'Microsoft.Network',
    'Microsoft.ManagedIdentity', 'Microsoft.ContainerRegistry', 'Microsoft.OperationalInsights']) {
    if (!providers.some(value => {
      const provider = object(value);
      return typeof provider.namespace === 'string' && provider.namespace.toLowerCase() === name.toLowerCase()
        && provider.registrationState === 'Registered';
    })) {
      throw new Error(`Provider ${name} must be registered by an authorized administrator before deployment.`);
    }
  }
  const group = `rg-${environment}`;
  const exists = execute(['group', 'exists', '--name', group, '--subscription', subscription]);
  if (typeof exists !== 'boolean') throw new Error('Could not establish resource group existence.');
  if (exists) {
    const resource = object(execute(['group', 'show', '--name', group, '--subscription', subscription]));
    if (resource.location !== location || object(resource.tags)['azd-env-name'] !== environment) {
      throw new Error('Dedicated resource group conflicts with the approved environment tag or location.');
    }
  }
  const permissions = array(object(rest(`${scope}/providers/Microsoft.Authorization/permissions?api-version=2022-04-01`)).value);
  const matches = (/** @type {unknown} */ pattern, /** @type {string} */ action) => {
    if (typeof pattern !== 'string') throw new Error('Invalid effective permission response.');
    return new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`, 'i').test(action);
  };
  for (const action of ['Microsoft.Resources/subscriptions/resourceGroups/write', 'Microsoft.Resources/deployments/write',
    'Microsoft.Authorization/roleAssignments/write', 'Microsoft.HorizonDb/clusters/write',
    'Microsoft.Network/virtualNetworks/write', 'Microsoft.ManagedIdentity/userAssignedIdentities/write',
    'Microsoft.App/managedEnvironments/write', 'Microsoft.App/containerApps/write', 'Microsoft.App/jobs/write',
    'Microsoft.ContainerRegistry/registries/write', 'Microsoft.ContainerRegistry/registries/push/write',
    'Microsoft.OperationalInsights/workspaces/write']) {
    if (!permissions.some(value => {
      const permission = object(value);
      return array(permission.actions).some(pattern => matches(pattern, action))
        && !array(permission.notActions).some(pattern => matches(pattern, action));
    })) throw new Error(`Effective subscription permissions do not grant ${action}.`);
  }
  const response = object(rest(`${scope}/providers/Microsoft.HorizonDb/locations/${location}/capabilities?api-version=2026-10-01-preview`));
  const entries = array(response.value);
  if (entries.length !== 1 || response.nextLink) {
    throw new Error('Expected exactly one complete regional HorizonDB capability catalog.');
  }
  const entry = object(entries[0]);
  const wrapped = 'properties' in entry;
  if ((!wrapped || 'location' in entry) && entry.location !== location) {
    throw new Error('HorizonDB capability catalog does not match the approved region.');
  }
  // Live List replies can be flat; the published ARM schema wraps the catalog.
  const properties = wrapped ? object(entry.properties) : entry;
  const cluster = object(properties.clusterCapabilities);
  if (!array(cluster.supportedPostgreSqlVersions).some(value => object(value).name === '17')) {
    throw new Error('The approved region does not advertise PostgreSQL 17.');
  }
  const processor = array(object(properties.poolCapabilities).supportedProcessors)
    .map(object).find(value => value.name === 'AMD');
  const selected = processor && array(processor.supportedGenerations).map(object)
    .find(value => value.computeGeneration === Number(generation));
  const provisioned = selected && array(selected.supportedComputeModels).map(object)
    .find(value => value.type === 'Provisioned');
  if (!provisioned) {
    throw new Error('The requested AMD generation does not advertise Provisioned compute in this region.');
  }
  if (!array(provisioned.supportedComputeSizes).some(value => object(value).vCores === 2)) {
    throw new Error('The requested AMD generation does not advertise the configured 2-vCore size.');
  }
  return 'Read-only preflight passed. Confirm 2-vCore capacity, policy, budget and ARM what-if before provisioning.';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(preflight());
  } catch (error) {
    console.error(error instanceof Error && !('stderr' in error) ? error.message
      : 'Azure preflight command failed. Check CLI authentication and read permissions; no resources were changed.');
    process.exitCode = 1;
  }
}
