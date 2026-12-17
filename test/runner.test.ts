import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRunner, parseWorkspace, shQuote, type Runner, type SshWorkspace } from '../src/core/runner';
import { sshArgs } from '../src/core/runner-ssh';
import { firstOutput } from './fixtures/streams';

const FAKE_SSH = new URL('./fixtures/fake-ssh.sh', import.meta.url).pathname;

let dir: string;
let runners: Runner[];

beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'runner-'));
  runners = [];
});

afterEach(async () => {
  await Promise.all(runners.map((r) => r.close()));
  rmSync(dir, { recursive: true, force: true });
});

function local(): Runner {
  const runner = createRunner({ kind: 'local', path: dir });
  runners.push(runner);
  return runner;
}

function fakeSsh(extraOptions: string[] = []) {
  const log = join(dir, 'ssh.log');
  const ws: SshWorkspace = { kind: 'ssh', host: 'box.example', path: dir };
  const runner = createRunner(ws, { sshBin: FAKE_SSH, sshOptions: ['-o', `FakeLog=${log}`, ...extraOptions] });
  runners.push(runner);
  const calls = () =>
    readFileSync(log, 'latin1')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => line.split('\0').slice(0, -1));
  return { runner, calls };
}

describe('workspace and quoting', () => {
  it('parseWorkspace accepts an absolute path and an ssh url', () => {
    expect(parseWorkspace('/home/me/repo')).toEqual({ kind: 'local', path: '/home/me/repo' });
    expect(parseWorkspace('ssh://box.example/srv/repo')).toEqual({
      kind: 'ssh',
      host: 'box.example',
      path: '/srv/repo',
    });
    expect(parseWorkspace('ssh://dev@box.example:2222/srv/my%20repo')).toEqual({
      kind: 'ssh',
      host: 'box.example',
      user: 'dev',
      port: 2222,
      path: '/srv/my repo',
    });
  });

  it('parseWorkspace rejects a relative path and an empty host', () => {
    expect(() => parseWorkspace('repo/dir')).toThrow(/absolute path or an ssh/);
    expect(() => parseWorkspace('ssh:///srv/repo')).toThrow(/empty host/);
    expect(() => parseWorkspace('ssh://box.example')).toThrow(/absolute path/);
    expect(() => parseWorkspace('ssh://box.example:0/srv')).toThrow(/port/);
  });

  it('parseWorkspace rejects a host or user that ssh could read as an option', () => {
    expect(() => parseWorkspace('ssh://-oProxyCommand=x/srv')).toThrow(/invalid ssh host/);
    // a password would be kept in the recent list: it is refused, and never repeated
    let refused = '';
    try {
      parseWorkspace('ssh://me:hunter2@box.example/srv');
    } catch (error) {
      refused = (error as Error).message;
    }
    expect(refused).toBe('an ssh url must not hold a password: ssh uses your keys');
    expect(() => parseWorkspace('ssh://-evil@box.example/srv')).toThrow(/invalid ssh user/);
  });

  it('shQuote round-trips spaces, quotes, dollar, backticks and newlines through sh -c', () => {
    const samples = ['plain', 'two words', "it's", 'a"b', '$HOME', '`id`', 'line1\nline2', '', '\\n', '*', '-n', '  pad  ', 'a\\b', '\\\\', 'end\\', '!bang', 'a!!b'];
    for (const sample of samples) {
      const out = execFileSync('sh', ['-c', `printf %s ${shQuote(sample)}`], { encoding: 'utf8' });
      expect(out).toBe(sample);
    }
  });

  it('shQuote writes quote, backslash and bang outside the quotes, where fish and csh read them like sh does', () => {
    // inside single quotes fish reads \\ and \' and csh expands !; outside them all three agree
    expect(shQuote("a\\b!c'd")).toBe(String.raw`'a'\\'b'\!'c'\''d'`);
    expect(shQuote('plain words')).toBe("'plain words'");
  });

  it('shQuote refuses a NUL byte', () => {
    expect(() => shQuote('a\0b')).toThrow(/NUL/);
  });
});

describe('local runner', () => {
  it('exec returns code, stdout and stderr locally', async () => {
    const result = await local().exec(['sh', '-c', 'echo out; echo err >&2; exit 3']);
    expect(result).toEqual({ code: 3, stdout: 'out\n', stderr: 'err\n' });
  });

  it('exec runs in the workspace path and honours cwd and env', async () => {
    const runner = local();
    expect((await runner.exec(['pwd'])).stdout).toBe(`${dir}\n`);
    const result = await runner.exec(['sh', '-c', 'pwd; echo "$GREETING"'], { cwd: '/', env: { GREETING: 'hi there' } });
    expect(result.stdout).toBe('/\nhi there\n');
  });

  it('exec honours timeoutMs and returns code 124', async () => {
    const started = Date.now();
    const result = await local().exec(['sleep', '30'], { timeoutMs: 100 });
    expect(result.code).toBe(124);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('spawn streams stdin to stdout', async () => {
    const proc = await local().spawn(['cat']);
    proc.stdin.end('ping\n');
    const [out, , exit] = await Promise.all([buffer(proc.stdout), buffer(proc.stderr), proc.exit]);
    expect(out.toString()).toBe('ping\n');
    expect(exit).toEqual({ code: 0, signal: null });
  });

  it('kill takes the whole process group', async () => {
    const proc = await local().spawn(['sh', '-c', 'sleep 30 & echo $!; wait']);
    proc.stderr.resume();
    const grandchild = Number.parseInt(await firstOutput(proc.stdout), 10);
    await proc.kill();
    await proc.exit;
    await vi.waitFor(() => expect(() => process.kill(grandchild, 0)).toThrow(), { timeout: 3000 });
  });

  it('kill treats a group that is already exiting as done, but reports other errors', async () => {
    const proc = await local().spawn(['sleep', '30']);
    proc.stderr.resume();
    const fail = (code: string) => () => {
      throw Object.assign(new Error(`kill ${code}`), { code });
    };
    const spy = vi.spyOn(process, 'kill');
    spy.mockImplementationOnce(fail('EPERM')); // what macOS answers for a group of exited, unreaped processes
    await expect(proc.kill()).resolves.toBeUndefined();
    spy.mockImplementationOnce(fail('EINVAL'));
    await expect(proc.kill()).rejects.toThrow('kill EINVAL');
    spy.mockRestore();
    await proc.kill('SIGKILL');
    await proc.exit;
  });

  it('spawn rejects when the command does not exist', async () => {
    await expect(local().spawn(['no-such-command-xyz'])).rejects.toThrow(/cannot run no-such-command-xyz/);
  });
});

describe('ssh runner over the fake ssh', () => {
  it('ssh spawn drops shell noise printed before the ready marker', async () => {
    const { runner } = fakeSsh(['-o', 'FakeNoise=Welcome!\\nLast login: never']);
    const proc = await runner.spawn(['echo', 'hello']);
    const [out, , exit] = await Promise.all([buffer(proc.stdout), buffer(proc.stderr), proc.exit]);
    expect(out.toString()).toBe('hello\n');
    expect(exit.code).toBe(0);
  });

  it('ssh exec drops it too', async () => {
    const { runner } = fakeSsh(['-o', 'FakeNoise=Welcome!\\nLast login: never']);
    expect(await runner.exec(['echo', 'hello'])).toEqual({ code: 0, stdout: 'hello\n', stderr: '' });
  });

  it('ssh exec returns the remote exit code and stderr', async () => {
    const { runner } = fakeSsh();
    const result = await runner.exec(['sh', '-c', 'echo out; echo err >&2; exit 7']);
    expect(result).toEqual({ code: 7, stdout: 'out\n', stderr: 'err\n' });
  });

  it('ssh runs in the workspace path and honours cwd and env', async () => {
    const { runner } = fakeSsh();
    const script = 'pwd; echo "$GREETING"';
    expect((await runner.exec(['sh', '-c', script], { env: { GREETING: "it's me" } })).stdout).toBe(`${dir}\nit's me\n`);
    expect((await runner.exec(['pwd'], { cwd: '/' })).stdout).toBe('/\n');
  });

  it('ssh spawn rejects with the remote reason when the command cannot start', async () => {
    const { runner } = fakeSsh();
    await expect(runner.spawn(['no-such-command-xyz'])).rejects.toThrow(/command not found: no-such-command-xyz/);
    await expect(runner.spawn(['true'], { cwd: join(dir, 'missing') })).rejects.toThrow(/missing/);
  });

  it('secretEnv reaches the process env and never appears in the logged ssh argv', async () => {
    const { runner, calls } = fakeSsh();
    const secret = `sk-live-9f8e7d "quoted" it's $HOME`;
    const result = await runner.exec(['sh', '-c', 'printf %s "$API_KEY"'], { env: {} });
    expect(result.stdout).toBe('');
    const proc = await runner.spawn(['sh', '-c', 'printf %s "$API_KEY"'], { secretEnv: { API_KEY: secret } });
    const [out] = await Promise.all([buffer(proc.stdout), buffer(proc.stderr), proc.exit]);
    expect(out.toString()).toBe(secret);
    expect(calls().flat().join(' ')).not.toContain('sk-live');
  });

  it('secretEnv rejects a bad name or a multi-line value without echoing the value', async () => {
    const { runner } = fakeSsh();
    await expect(runner.spawn(['true'], { secretEnv: { 'BAD-NAME': 'x' } })).rejects.toThrow(/BAD-NAME/);
    const error = await runner.spawn(['true'], { secretEnv: { TOKEN: 'line1\nsecret-two' } }).catch((e: Error) => e);
    expect(String(error)).toContain('TOKEN');
    expect(String(error)).not.toContain('secret-two');
  });

  it('ssh kill sends the signal to the remote pid', async () => {
    const { runner, calls } = fakeSsh();
    const proc = await runner.spawn(['sh', '-c', 'echo $$; exec sleep 30']);
    proc.stderr.resume();
    const remotePid = (await firstOutput(proc.stdout)).trim();
    await proc.kill('SIGTERM');
    await proc.exit;
    const killCall = calls().find((args) => (args.at(-1) ?? '').includes('kill -s TERM'));
    expect(killCall?.at(-1)).toContain(remotePid);
    expect(() => process.kill(Number(remotePid), 0)).toThrow();
  });

  it('ssh close ends the control master', async () => {
    const { runner, calls } = fakeSsh();
    await runner.exec(['true']);
    await runner.close();
    const last = calls().at(-1) ?? [];
    expect(last).toContain('-O');
    expect(last).toContain('exit');
  });
});

describe('ssh arguments', () => {
  const ws: SshWorkspace = { kind: 'ssh', host: 'box.example', user: 'dev', port: 2222, path: '/srv' };

  it('controlPath stays under 100 chars for a 60 char hostname', () => {
    const option = sshArgs({ ...ws, host: 'h'.repeat(60) }).find((arg) => arg.startsWith('ControlPath='));
    if (option === undefined) throw new Error('no ControlPath option');
    expect(option.length - 'ControlPath='.length).toBeLessThan(100);
  });

  it('default ssh args never disable host-key checking', () => {
    const text = sshArgs(ws).join(' ');
    expect(text).not.toMatch(/StrictHostKeyChecking|UserKnownHostsFile|CheckHostIP/i);
    expect(text).toContain('BatchMode=yes');
  });

  it('options from the caller come before the defaults, so they win', () => {
    const args = sshArgs(ws, ['-o', 'ServerAliveInterval=1']);
    expect(args.indexOf('ServerAliveInterval=1')).toBeLessThan(args.indexOf('ServerAliveInterval=15'));
  });

  it('ssh args put the port before the destination and end options with --', () => {
    const args = sshArgs(ws);
    expect(args.slice(-4)).toEqual(['-p', '2222', '--', 'dev@box.example']);
  });
});
