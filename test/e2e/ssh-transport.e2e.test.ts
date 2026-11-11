import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRunner, type Runner } from '../../src/core/runner';
import { firstOutput } from '../fixtures/streams';
import { startSshd, type Sshd } from '../fixtures/sshd';

// COCKPIT_E2E=1 builds a Debian sshd image and runs against it. With the flag set and Docker down
// these tests fail on purpose; without the flag they are skipped.
describe.skipIf(process.env.COCKPIT_E2E !== '1')('ssh transport over a real sshd', () => {
  let sshd: Sshd;
  let runners: Runner[] = [];

  beforeAll(async () => {
    sshd = await startSshd();
  }, 300_000);

  afterEach(async () => {
    await Promise.all(runners.map((r) => r.close()));
    runners = [];
  });

  afterAll(async () => {
    await sshd?.stop();
  });

  function runner(...extraOptions: string[]): Runner {
    const r = createRunner(sshd.ws, { sshOptions: [...sshd.sshOptions, ...extraOptions] });
    runners.push(r);
    return r;
  }

  /** How many remote processes match a pattern; write the pattern like `sleep 30[12]` so pgrep skips its own shell. */
  async function remoteCount(pattern: string): Promise<number> {
    const result = await sshd.exec(`pgrep -c -f '${pattern}' || true`);
    return Number(result.stdout.trim());
  }

  it('a cat process echoes a 1 MB line byte for byte', { timeout: 30_000 }, async () => {
    const payload = Buffer.concat([randomBytes(1024 * 1024), Buffer.from('\n')]);
    const proc = await runner().spawn(['cat']);
    proc.stdin.end(payload);
    const [out] = await Promise.all([buffer(proc.stdout), buffer(proc.stderr), proc.exit]);
    expect(out.length).toBe(payload.length);
    expect(out.equals(payload)).toBe(true);
  });

  it('stdout stays clean despite a noisy bashrc', { timeout: 30_000 }, async () => {
    const { ws, sshOptions } = sshd;
    const plain = await new Promise<string>((resolve, reject) => {
      const args = [...sshOptions, '-o', 'BatchMode=yes', '-p', String(ws.port), `${ws.user}@${ws.host}`, 'true'];
      execFile('ssh', args, { encoding: 'utf8' }, (error, stdout) => (error === null ? resolve(stdout) : reject(error)));
    });
    expect(plain).toContain('NOISE'); // the server really is noisy, so the next line proves something
    expect(await runner().exec(['echo', 'clean'])).toEqual({ code: 0, stdout: 'clean\n', stderr: '' });
  });

  it('three concurrent spawns share one master connection', { timeout: 30_000 }, async () => {
    const r = runner();
    const procs = await Promise.all([1, 2, 3].map(() => r.spawn(['sleep', '60'])));
    for (const p of procs) {
      p.stdout.resume();
      p.stderr.resume();
    }
    expect(await remoteCount('^sleep 60$')).toBe(3);
    // one sshd child per connection, however many sessions ride on it; earlier tests' ones may still be exiting
    await vi.waitFor(async () => expect(await remoteCount('^sshd: cockpit@notty$')).toBe(1), { timeout: 5000 });
    await Promise.all(procs.map((p) => p.kill('SIGKILL')));
  });

  it('kill reaps the remote process and its children', { timeout: 30_000 }, async () => {
    const proc = await runner().spawn(['sh', '-c', 'sleep 301 & sleep 302 & wait']);
    proc.stdout.resume();
    proc.stderr.resume();
    await vi.waitFor(async () => expect(await remoteCount('^sleep 30[12]$')).toBe(2), { timeout: 5000 });
    await proc.kill('SIGTERM');
    await proc.exit;
    await vi.waitFor(async () => expect(await remoteCount('sleep 30[12]')).toBe(0), { timeout: 5000 });
  });

  it('exec timeout reaps the remote process tree', { timeout: 30_000 }, async () => {
    const result = await runner().exec(['sh', '-c', 'sleep 303 & sleep 304 & wait'], { timeoutMs: 1500 });
    expect(result.code).toBe(124);
    await vi.waitFor(async () => expect(await remoteCount('sleep 30[34]')).toBe(0), { timeout: 5000 });
  });

  it('closing stdin ends a stdio process and exit resolves', { timeout: 30_000 }, async () => {
    const proc = await runner().spawn(['cat']);
    proc.stdout.resume();
    proc.stderr.resume();
    proc.stdin.end();
    expect(await proc.exit).toEqual({ code: 0, signal: null });
  });

  it('a dropped connection resolves exit non-zero within 10 s', { timeout: 30_000 }, async () => {
    const proc = await runner('-o', 'ServerAliveInterval=1', '-o', 'ServerAliveCountMax=2').spawn(['sleep', '60']);
    proc.stdout.resume();
    proc.stderr.resume();
    const started = Date.now();
    await sshd.exec("pkill -STOP -f 'sshd: cockpi[t]'"); // the server stops answering; the tcp connection stays up
    try {
      const exit = await proc.exit;
      expect(exit.code).not.toBe(0);
      expect(Date.now() - started).toBeLessThan(10_000);
    } finally {
      await sshd.exec("pkill -KILL -f 'sshd: cockpi[t]'"); // later tests count connections
    }
  });

  it('secretEnv is visible to the remote process env but not in ps args', { timeout: 30_000 }, async () => {
    const secret = `sk-e2e-${randomUUID()}`;
    const proc = await runner().spawn(['sh', '-c', 'echo "$API_KEY"; exec sleep 31'], { secretEnv: { API_KEY: secret } });
    proc.stderr.resume();
    expect((await firstOutput(proc.stdout)).trim()).toBe(secret);
    const ps = (await sshd.exec('ps -eo args')).stdout;
    expect(ps).toContain('sleep 31'); // ps sees the process, so its silence about the secret means something
    expect(ps).not.toContain(secret);
    await proc.kill('SIGKILL');
  });
});
