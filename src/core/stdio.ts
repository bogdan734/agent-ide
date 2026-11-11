import type { ChildProcess } from 'node:child_process';
import { constants } from 'node:os';
import { buffer } from 'node:stream/consumers';
import type { ExecResult, ExitInfo, StdioProcess } from './runner-types';

/** What `timeout(1)` reports. */
export const TIMEOUT_CODE = 124;
const GRACE_MS = 2000;

/** Resolves once the child runs; rejects with the reason when it cannot start. */
export function whenSpawned(child: ChildProcess, what: string): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once('spawn', () => resolve());
    child.once('error', (error) => reject(new Error(`cannot run ${what}: ${error.message}`)));
  });
}

export function describeExit({ code, signal }: ExitInfo): string {
  return signal === null ? `exit ${code}` : `signal ${signal}`;
}

/** Exit status as a shell reports it: the code, or 128 plus the signal number. */
function exitCode({ code, signal }: ExitInfo): number {
  if (code !== null) return code;
  return 128 + (signal === null ? 0 : (constants.signals[signal] ?? 0));
}

/** Closes stdin, reads a process to the end. After `timeoutMs` the process is killed and the code is 124. */
export async function collect(proc: StdioProcess, timeoutMs?: number): Promise<ExecResult> {
  proc.stdin.end();
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  const killFailed = new Promise<never>((_, reject) => {
    if (timeoutMs === undefined) return;
    timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL').catch(reject);
    }, timeoutMs);
  });
  try {
    const finished = Promise.all([buffer(proc.stdout), buffer(proc.stderr), proc.exit]);
    const [stdout, stderr, exit] = await Promise.race([finished, killFailed]);
    return {
      code: timedOut ? TIMEOUT_CODE : exitCode(exit),
      stdout: stdout.toString('utf8'),
      stderr: stderr.toString('utf8'),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** SIGTERM to all, then SIGKILL to those still running after the grace period. */
export async function terminateAll(procs: StdioProcess[]): Promise<void> {
  await Promise.all(procs.map((p) => p.kill('SIGTERM')));
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), GRACE_MS);
  });
  const outcome = await Promise.race([Promise.all(procs.map((p) => p.exit)).then(() => 'exited' as const), late]);
  clearTimeout(timer);
  if (outcome === 'late') await Promise.all(procs.map((p) => p.kill('SIGKILL')));
}
