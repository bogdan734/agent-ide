import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRunner, type Runner } from '../../src/core/runner';
import { startSshd, type Sshd } from '../fixtures/sshd';
import { firstOutput } from '../fixtures/streams';

// The runner hands the login shell one line, `exec sh -c '<script>' ...`, and everything after that runs in sh. These
// tests check that line against the login shells a server may give a user. csh and tcsh are not among them: they cannot
// quote a newline or a `!` in a way the other shells agree on, so the README names them unsupported.
// COCKPIT_E2E=1, like the other e2e tests.
const SHELLS = [
  ['bash', 'cockpit'],
  ['zsh', 'zshuser'],
  ['dash', 'dashuser'],
  ['fish', 'fishuser'],
] as const;

// Quotes, a dollar, backticks, backslashes, two spaces, a glob and a newline: all of it has to arrive as one argument.
const AWKWARD = `it's "quoted" $HOME \`x\` back\\slash \\\\ two  spaces * [a-z] !bang\nsecond line`;

describe.skipIf(process.env.COCKPIT_E2E !== '1')('login shells over a real sshd', () => {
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

  const runnerFor = (user: string): Runner => {
    const r = createRunner({ ...sshd.ws, user, path: `/home/${user}` }, { sshOptions: sshd.sshOptions });
    runners.push(r);
    return r;
  };

  describe.each(SHELLS)('%s', (_shell, user) => {
    it('hands every argument over unchanged, and runs in the directory asked for', { timeout: 30_000 }, async () => {
      const runner = runnerFor(user);
      expect(await runner.exec(['printf', '%s', AWKWARD])).toMatchObject({ code: 0, stdout: AWKWARD });
      expect((await runner.exec(['pwd'], { cwd: '/tmp' })).stdout).toBe('/tmp\n');
      expect(await runner.exec(['sh', '-c', 'exit 7'])).toMatchObject({ code: 7 });
      await expect(runner.exec(['no-such-command-here'])).rejects.toThrow(/command not found/);
    });

    it('hands a secret to the process, not to its arguments', { timeout: 30_000 }, async () => {
      const secret = `sk-shell-${randomUUID()}`;
      const proc = await runnerFor(user).spawn(['sh', '-c', 'echo "$API_KEY"; exec sleep 311'], { secretEnv: { API_KEY: secret } });
      proc.stderr.resume();
      expect((await firstOutput(proc.stdout)).trim()).toBe(secret);
      const ps = (await sshd.exec('ps -eo args')).stdout;
      expect(ps).toContain('sleep 311');
      expect(ps).not.toContain(secret);
      await proc.kill('SIGKILL');
    });

    it('kill reaps the process and its children', { timeout: 30_000 }, async () => {
      const proc = await runnerFor(user).spawn(['sh', '-c', 'sleep 312 & sleep 313 & wait']);
      proc.stdout.resume();
      proc.stderr.resume();
      const count = async (pattern: string) => Number((await sshd.exec(`pgrep -c -f '${pattern}' || true`)).stdout.trim());
      await vi.waitFor(async () => expect(await count('^sleep 31[23]$')).toBe(2), { timeout: 5000 });
      await proc.kill('SIGTERM');
      await proc.exit;
      await vi.waitFor(async () => expect(await count('sleep 31[23]')).toBe(0), { timeout: 5000 });
    });
  });
});
