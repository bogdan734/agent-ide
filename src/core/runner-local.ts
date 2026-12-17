import { spawn as nodeSpawn } from 'node:child_process';
import type { ExecOpts, ExecResult, ExitInfo, LocalWorkspace, Runner, SpawnOpts, StdioProcess, ShellCommand } from './runner-types';
import { collect, terminateAll, whenSpawned } from './stdio';

function signalGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch (error) {
    // ESRCH: already gone. EPERM: macOS says so for a group whose members have exited but are not reaped yet.
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ESRCH' && code !== 'EPERM') throw error;
  }
}

/** Runs commands on this machine. Each child leads its own process group, so `kill` reaches its whole tree. */
export class LocalRunner implements Runner {
  readonly kind = 'local' as const;
  private readonly live = new Set<StdioProcess>();

  constructor(private readonly ws: LocalWorkspace) {}

  shell(cwd: string): ShellCommand {
    return { argv: [process.env.SHELL || '/bin/sh', '-l'], cwd };
  }

  async exec(cmd: string[], o: ExecOpts = {}): Promise<ExecResult> {
    const proc = await this.spawn(cmd, { cwd: o.cwd, env: o.env });
    return collect(proc, o.timeoutMs);
  }

  async spawn(cmd: string[], o: SpawnOpts = {}): Promise<StdioProcess> {
    const [file, ...args] = cmd;
    if (file === undefined) throw new Error('runner: empty command');
    const child = nodeSpawn(file, args, {
      cwd: o.cwd ?? this.ws.path,
      env: { ...process.env, ...o.env, ...o.secretEnv },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    const exit = new Promise<ExitInfo>((resolve) => {
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    await whenSpawned(child, file);
    child.stdin.on('error', () => undefined); // EPIPE when the child exits first; `exit` reports the outcome
    const proc: StdioProcess = {
      stdin: child.stdin,
      stdout: child.stdout,
      stderr: child.stderr,
      exit,
      kill: async (signal = 'SIGTERM') => signalGroup(child.pid, signal),
    };
    this.live.add(proc);
    void exit.then(() => this.live.delete(proc));
    return proc;
  }

  async close(): Promise<void> {
    await terminateAll([...this.live]);
  }
}
