import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRunner, type ExecResult, type SshWorkspace } from '../../src/core/runner';

const IMAGE = 'cockpit-sshd:e2e';
const REAL_IMAGE = 'cockpit-sshd:real'; // the same server plus the real Claude adapter and Gemini CLI
const CONTEXT = new URL('./', import.meta.url).pathname;
const DOCKERFILE = new URL('./sshd/Dockerfile', import.meta.url).pathname;
const PACKAGE_JSON = new URL('../../package.json', import.meta.url);
const READY_TIMEOUT_MS = 30_000;

/** The one pinned SDK version, so the server runs the same ACP the client was built against. */
function acpSdkVersion(): string {
  const pkg = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8')) as { dependencies?: Record<string, string> };
  const version = pkg.dependencies?.['@agentclientprotocol/sdk'];
  if (version === undefined) throw new Error('package.json has no @agentclientprotocol/sdk dependency');
  return version;
}

export type Sshd = {
  ws: SshWorkspace;
  /** Options that let the test ssh in: the temp key, and no host-key prompts for this throwaway host. */
  sshOptions: string[];
  /** Runs a shell command inside the container as root, to look at the server from outside ssh. */
  exec(cmd: string): Promise<ExecResult>;
  stop(): Promise<void>;
};

function run(bin: string, args: string[]): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error === null) return resolve({ code: 0, stdout, stderr });
      if (typeof error.code === 'number') return resolve({ code: error.code, stdout, stderr });
      reject(new Error(`cannot run ${bin}: ${error.message}`, { cause: error }));
    });
  });
}

async function mustRun(bin: string, args: string[]): Promise<string> {
  const result = await run(bin, args);
  if (result.code !== 0) throw new Error(`${bin} ${args.slice(0, 2).join(' ')} failed (exit ${result.code}): ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/**
 * Builds the image (network needed the first time, cached after), starts a container with sshd on a
 * random localhost port and waits until a login works. Rejects when Docker is not available.
 */
export async function startSshd(o: { realAgents?: boolean } = {}): Promise<Sshd> {
  const real = o.realAgents === true;
  const image = real ? REAL_IMAGE : IMAGE;
  const keyDir = mkdtempSync(join(realpathSync(tmpdir()), 'cockpit-sshd-'));
  let container: string | undefined;
  const stop = async (): Promise<void> => {
    try {
      if (container !== undefined) await mustRun('docker', ['rm', '-f', container]);
    } finally {
      rmSync(keyDir, { recursive: true, force: true });
    }
  };
  try {
    const buildArgs = ['--build-arg', `ACP_SDK_VERSION=${acpSdkVersion()}`, ...(real ? ['--build-arg', 'REAL_AGENTS=1'] : [])];
    const built = await run('docker', ['build', '--quiet', '--tag', image, ...buildArgs, '--file', DOCKERFILE, CONTEXT]);
    if (built.code !== 0) throw new Error(`docker build failed (is Docker running?): ${built.stderr.trim()}`);
    const key = join(keyDir, 'id');
    await mustRun('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'cockpit-e2e', '-f', key]);
    const publicKey = readFileSync(`${key}.pub`, 'utf8').trim();
    // The real agents may need a service on this machine (a local model server), reachable as host.docker.internal.
    const hostAccess = real ? ['--add-host', 'host.docker.internal:host-gateway'] : [];
    container = await mustRun('docker', ['run', '--detach', '--rm', '--publish', '127.0.0.1::22', ...hostAccess, '--env', `AUTHORIZED_KEY=${publicKey}`, image]);
    const mapping = await mustRun('docker', ['port', container, '22/tcp']);
    const port = Number(mapping.split('\n')[0]?.split(':').at(-1));
    if (!Number.isInteger(port)) throw new Error(`cannot read the published ssh port from: ${mapping}`);

    const ws: SshWorkspace = { kind: 'ssh', host: '127.0.0.1', user: 'cockpit', port, path: '/home/cockpit' };
    const sshOptions = ['-i', key, '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null'];
    await waitForLogin(ws, sshOptions);
    const id = container;
    return { ws, sshOptions, exec: (cmd) => run('docker', ['exec', id, 'sh', '-c', cmd]), stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function waitForLogin(ws: SshWorkspace, sshOptions: string[]): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let lastError: unknown;
  while (Date.now() < deadline) {
    const runner = createRunner(ws, { sshOptions });
    try {
      if ((await runner.exec(['true'])).code === 0) return;
    } catch (error) {
      lastError = error; // sshd is still starting: refused or reset
    } finally {
      await runner.close();
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`sshd did not accept a login within ${READY_TIMEOUT_MS} ms`, { cause: lastError });
}
