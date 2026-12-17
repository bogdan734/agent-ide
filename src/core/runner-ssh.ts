import { execFile, spawn as nodeSpawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { PassThrough, Transform, type TransformCallback } from 'node:stream';
import type { ExecOpts, ExecResult, ExitInfo, Runner, SpawnOpts, SshWorkspace, StdioProcess, ShellCommand } from './runner-types';
import { shQuote } from './shell';
import { collect, describeExit, terminateAll, whenSpawned } from './stdio';

const CONTROL_TIMEOUT_MS = 10_000;
const STDERR_TAIL = 4096;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const READY = /<<COCKPIT-READY (\d+)>>\n/;

// Runs on the server as `sh -c <script> cockpit <cwd> <command...>`: read the environment line from
// stdin, enter the directory, check the command exists, print the marker with the pid the command
// keeps, then replace the shell with the command. Anything the login shell prints before the
// marker (banners, rc files) is dropped by the client.
const REMOTE_SCRIPT = [
  'IFS= read -r env_line || exit 98',
  'cd -- "$1" || exit 99',
  'shift',
  'eval "$env_line"',
  'command -v "$1" >/dev/null || { echo "cockpit: command not found: $1" >&2; exit 127; }',
  'echo "<<COCKPIT-READY $$>>"',
  'exec "$@"',
].join('; ');

function destination(ws: SshWorkspace): string {
  return ws.user === undefined ? ws.host : `${ws.user}@${ws.host}`;
}

// macOS tmpdir paths are too long for a unix socket (104 bytes, and ssh appends 17 more while
// binding), so sockets live under /tmp. One master per user, host and port.
function controlDir(): string {
  return `/tmp/cockpit-${userInfo().uid}`;
}

function controlPath(ws: SshWorkspace): string {
  const id = createHash('sha256').update(`${destination(ws)}:${ws.port ?? 22}`).digest('hex').slice(0, 12);
  return `${controlDir()}/${id}`;
}

function ensureControlDir(): void {
  const dir = controlDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== userInfo().uid || (stat.mode & 0o077) !== 0) {
    throw new Error(`${dir} must be a directory owned by you with mode 700`);
  }
}

/** Everything before the remote command. ssh keeps the first value of an option, so the caller's `extra` goes before the defaults and wins. */
export function sshArgs(ws: SshWorkspace, extra: string[] = [], tty: '-T' | '-tt' = '-T'): string[] {
  return [
    tty,
    ...extra,
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=15',
    '-o', 'ControlMaster=auto',
    '-o', 'ControlPersist=60',
    '-o', `ControlPath=${controlPath(ws)}`,
    '-o', 'ServerAliveInterval=15',
    '-o', 'LogLevel=ERROR',
    ...(ws.port === undefined ? [] : ['-p', String(ws.port)]),
    '--',
    destination(ws),
  ];
}

// `exec` makes the login shell replace itself with sh, whatever the shell is: the command then leads its own process
// group, which is what `signalRemote` kills. bash and zsh do that on their own; dash, fish and others stay as parents.
function remoteShell(...argv: string[]): string {
  return `exec ${['sh', '-c', ...argv].map(shQuote).join(' ')}`;
}

function remoteCommand(cmd: string[], cwd: string): string {
  return remoteShell(REMOTE_SCRIPT, 'cockpit', cwd, ...cmd);
}

/** The first line sent to the remote shell. Refuses what cannot be sent, never echoing a value. */
function environmentLine(env: Record<string, string> = {}, secretEnv: Record<string, string> = {}): string {
  const pairs = Object.entries({ ...env, ...secretEnv });
  for (const [name, value] of pairs) {
    if (!ENV_NAME.test(name)) throw new Error(`invalid environment variable name: ${name}`);
    if (value.includes('\n')) throw new Error(`environment variable ${name} contains a newline`);
  }
  return pairs.length === 0 ? '' : `export ${pairs.map(([name, value]) => `${name}=${shQuote(value)}`).join(' ')}`;
}

/** Runs ssh to completion for a control request (a remote kill, closing the master). */
function runSsh(bin: string, args: string[]): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { encoding: 'utf8', timeout: CONTROL_TIMEOUT_MS }, (error, stdout, stderr) => {
      if (error === null) return resolve({ code: 0, stdout, stderr });
      if (typeof error.code === 'number') return resolve({ code: error.code, stdout, stderr });
      reject(new Error(`cannot run ${bin}: ${error.message}`, { cause: error }));
    });
  });
}

/** Drops everything up to the ready marker, reports the pid in it, and passes the rest through. */
class ReadyFilter extends Transform {
  private head: Buffer | null = Buffer.alloc(0); // null once the marker has been seen

  constructor(
    private readonly onReady: (pid: number) => void,
    private readonly onEndedEarly: () => void,
  ) {
    super();
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    if (this.head === null) return done(null, chunk);
    const head = Buffer.concat([this.head, chunk]);
    const match = READY.exec(head.toString('latin1')); // latin1 keeps string offsets equal to byte offsets
    if (match === null) {
      this.head = head;
      return done();
    }
    this.head = null;
    this.onReady(Number(match[1]));
    done(null, head.subarray(match.index + match[0].length));
  }

  override _flush(done: TransformCallback): void {
    if (this.head !== null) this.onEndedEarly();
    done();
  }
}

/** Runs commands on a server through the system ssh, over one multiplexed connection per host. */
export class SshRunner implements Runner {
  readonly kind = 'ssh' as const;
  private readonly live = new Set<StdioProcess>();
  private starts: Promise<unknown> = Promise.resolve();
  private used = false;

  constructor(
    private readonly ws: SshWorkspace,
    private readonly sshBin: string,
    private readonly sshOptions: string[],
  ) {
    ensureControlDir();
  }

  shell(cwd: string): ShellCommand {
    ensureControlDir();
    const login = remoteShell('cd "$1" && exec "${SHELL:-/bin/sh}" -l', 'sh', cwd);
    return { argv: [this.sshBin, ...sshArgs(this.ws, this.sshOptions, '-tt'), login] };
  }

  async exec(cmd: string[], o: ExecOpts = {}): Promise<ExecResult> {
    const proc = await this.spawn(cmd, { cwd: o.cwd, env: o.env });
    return collect(proc, o.timeoutMs);
  }

  // Concurrent first connections each open their own master (measured on a real sshd), so commands
  // start one at a time: the first creates the shared connection and the rest ride on it.
  spawn(cmd: string[], o: SpawnOpts = {}): Promise<StdioProcess> {
    const started = this.starts.then(() => this.start(cmd, o));
    this.starts = started.catch(() => undefined); // the caller gets the error from `started`; the queue only moves on
    return started;
  }

  private async start(cmd: string[], o: SpawnOpts): Promise<StdioProcess> {
    if (cmd.length === 0) throw new Error('runner: empty command');
    const envLine = environmentLine(o.env, o.secretEnv);
    const args = [...sshArgs(this.ws, this.sshOptions), remoteCommand(cmd, o.cwd ?? this.ws.path)];
    this.used = true;
    const child = nodeSpawn(this.sshBin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const exit = new Promise<ExitInfo>((resolve) => {
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    await whenSpawned(child, this.sshBin);
    child.stdin.on('error', () => undefined); // EPIPE when ssh exits first; the handshake error or `exit` says why
    child.stdin.write(`${envLine}\n`);

    let starting = true;
    let stderrTail = '';
    child.stderr.on('data', (chunk: Buffer) => {
      if (starting) stderrTail = (stderrTail + chunk.toString('utf8')).slice(-STDERR_TAIL);
    });
    const stderr = child.stderr.pipe(new PassThrough());
    const started = new Promise<{ pid: number; stdout: ReadyFilter }>((resolve, reject) => {
      const stdout = new ReadyFilter(
        (pid) => resolve({ pid, stdout }),
        () => reject(new Error('output ended before the ready marker')),
      );
      child.stdout.pipe(stdout);
    });
    let ready: { pid: number; stdout: ReadyFilter };
    try {
      ready = await started;
    } catch (cause) {
      const reason = stderrTail.trim();
      throw new Error(
        `ssh ${destination(this.ws)}: the command did not start (${describeExit(await exit)})${reason === '' ? '' : `: ${reason}`}`,
        { cause },
      );
    } finally {
      starting = false;
    }

    let finished = false;
    const proc: StdioProcess = {
      stdin: child.stdin,
      stdout: ready.stdout,
      stderr,
      exit,
      kill: async (signal = 'SIGTERM') => {
        if (!finished) await this.signalRemote(ready.pid, signal);
      },
    };
    this.live.add(proc);
    void exit.then(() => {
      finished = true;
      this.live.delete(proc);
    });
    return proc;
  }

  async close(): Promise<void> {
    try {
      await terminateAll([...this.live]);
    } finally {
      if (this.used) await this.exitMaster();
    }
  }

  // Under sshd the command leads its own process group, so `-pid` reaches its children; the second
  // kill covers a pid that is not a group leader. Over the shared connection, so no new login.
  private async signalRemote(pid: number, signal: NodeJS.Signals): Promise<void> {
    if (!/^SIG[A-Z0-9]+$/.test(signal)) throw new Error(`invalid signal: ${signal}`);
    const name = signal.slice(3);
    const script = `kill -s ${name} -- -${pid} 2>/dev/null || kill -s ${name} ${pid} 2>/dev/null; true`;
    const result = await runSsh(this.sshBin, [...sshArgs(this.ws, this.sshOptions), remoteShell(script)]);
    if (result.code !== 0) {
      throw new Error(`ssh ${destination(this.ws)}: could not send ${signal} (exit ${result.code}): ${result.stderr.trim()}`);
    }
  }

  private async exitMaster(): Promise<void> {
    const result = await runSsh(this.sshBin, sshArgs(this.ws, [...this.sshOptions, '-O', 'exit']));
    // ControlPersist ends an idle master after 60 s, so "no master to talk to" is a normal outcome.
    if (result.code !== 0 && !result.stderr.includes('Control socket connect')) {
      throw new Error(`ssh ${destination(this.ws)}: could not end the shared connection: ${result.stderr.trim()}`);
    }
  }
}
