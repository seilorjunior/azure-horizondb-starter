import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** @param {string} command @param {string[]} args */
function execute(command, args) {
  const result = spawnSync(command, args, {
    encoding: 'utf8', timeout: 15_000, windowsHide: true,
    shell: process.platform === 'win32' && command.endsWith('.cmd'),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error || result.status !== 0) throw new Error('Prerequisite command failed.');
  return result.stdout.trim();
}

/** @param {number} port @returns {Promise<boolean>} */
function portFree(port) {
  return new Promise(resolve => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(error => resolve(!error)));
  });
}

/**
 * Inspect local prerequisites only; never log tool output or environment values.
 * @param {{ azure?: boolean, tests?: boolean }} options
 * @param {{execute?: typeof execute, portFree?: typeof portFree, env?: NodeJS.ProcessEnv,
 * version?: string, platform?: NodeJS.Platform}} dependencies
 */
export async function doctor(options = {}, dependencies = {}) {
  const run = dependencies.execute ?? execute;
  const free = dependencies.portFree ?? portFree;
  const env = dependencies.env ?? process.env;
  const version = dependencies.version ?? process.versions.node;
  const platform = dependencies.platform ?? process.platform;
  /** @type {{name: string, status: 'PASS' | 'FAIL' | 'WARN', detail: string}[]} */
  const checks = [];
  /** @param {string} name @param {boolean} ok @param {string} detail @param {boolean} [required] */
  const record = (name, ok, detail, required = true) =>
    checks.push({ name, status: ok ? 'PASS' : required ? 'FAIL' : 'WARN', detail });
  /** @param {string} command @param {string[]} args @param {(text: string) => boolean} [valid] */
  const command = (command, args, valid = text => text.length > 0) => {
    try { return valid(run(command, args)); } catch { return false; }
  };
  const [major, minor] = version.split('.').map(Number);
  record('Node', major === 24 || (major === 22 && minor >= 12), 'Use Node 24 or Node 22.12+ (22.x).');
  record('npm', Boolean(env.npm_execpath), 'Launch with npm run doctor; npm must be installed.');
  record('Docker Compose', command('docker', ['compose', 'version']), 'Install Docker with the Compose v2 plugin.');
  record('Docker engine', command('docker', ['info', '--format', '{{.OSType}}'], text => text === 'linux'),
    'Start an accessible Linux-container engine; no containers are created.');
  const bash = env.BASH_EXECUTABLE ?? (platform === 'win32'
    ? join(env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe') : 'bash');
  record('Bash', command(bash, ['--noprofile', '--norc', '-c', 'printf bash']),
    'Install Bash (Git Bash on Windows), or set BASH_EXECUTABLE.', Boolean(options.tests || (options.azure && platform !== 'win32')));
  record('PowerShell', command('pwsh', ['-NoLogo', '-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'],
    text => {
      const [major, minor] = text.split('.').map(Number);
      return major > 7 || (major === 7 && minor >= 3);
    }), 'Install PowerShell 7.3+.', Boolean(options.tests || (options.azure && platform === 'win32')));
  for (const port of [8080, 5173]) {
    record(`Port ${port}`, await free(port), `Port ${port} must be free on loopback; stop only your own service.`);
  }
  const guid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  for (const name of ['ENTRA_TENANT_ID', 'ENTRA_CLIENT_ID']) {
    record(name, guid.test(env[name] ?? ''), `Set ${name} to the real public Entra GUID; values are never printed.`);
  }
  if (options.azure) {
    const az = platform === 'win32' ? 'az.cmd' : 'az';
    record('Azure CLI', command(az, ['version', '--output', 'json']), 'Install Azure CLI; this check does not authenticate.');
    record('Bicep', command(az, ['bicep', 'version']), 'Install Bicep through Azure CLI.');
    record('azd', command('azd', ['version'], text => {
      const version = text.match(/\b(\d+)\.(\d+)\.(\d+)\b/);
      return Boolean(version && (Number(version[1]) > 1 || (Number(version[1]) === 1
        && (Number(version[2]) > 35 || (Number(version[2]) === 35 && Number(version[3]) >= 1)))));
    }), 'Install Azure Developer CLI 1.35.1+.');
    if (platform !== 'win32') record('curl', command('curl', ['--version']), 'Install curl for Bash deployment verification.');
  }
  return checks;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    console.log('npm run doctor -- [--tests] [--azure]\nRead-only local checks. --tests requires both shells; --azure checks deployment tools.\nNo login, cloud calls, installs, context changes, or resource creation. Real Entra configuration is required.');
  } else if (args.some(arg => !['--tests', '--azure'].includes(arg))) {
    console.error('Unknown doctor option. Use npm run doctor -- --help.');
    process.exitCode = 1;
  } else {
    const checks = await doctor({ azure: args.includes('--azure'), tests: args.includes('--tests') });
    for (const check of checks) console.log(`${check.status} ${check.name}: ${check.detail}`);
    console.log('GUID shape and local tools do not prove Entra consent, Azure access, capacity, policy, budget or deployment readiness.');
    if (checks.some(check => check.status === 'FAIL')) process.exitCode = 1;
  }
}
