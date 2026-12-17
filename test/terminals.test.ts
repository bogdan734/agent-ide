import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRunner, type Runner } from '../src/core/runner';
import { createTerminals, type Terminals } from '../src/core/terminals';

const FAKE_SSH = new URL('./fixtures/fake-ssh.sh', import.meta.url).pathname;
let dir: string;
let terminals: Terminals;
let runners: Runner[];
let output: string;
let exit: number | undefined;

beforeEach(() => {
  vi.stubEnv('SHELL', '/bin/sh'); // not the person's own shell and its startup files
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'terminals-'));
  runners = [];
  output = '';
  exit = undefined;
  terminals = createTerminals();
  terminals.onEvent((event) => {
    if ('data' in event) output += event.data;
    else exit = event.exit;
  });
});

afterEach(async () => {
  terminals.closeAll();
  await Promise.all(runners.map((runner) => runner.close()));
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const runner = (made: Runner) => (runners.push(made), made);
const says = (text: string) => vi.waitFor(() => expect(output).toContain(text), { timeout: 5000 });

describe('terminals', () => {
  it('open the login shell in the folder at the size given, take input and resize, and say how it ended', async () => {
    const id = terminals.open(runner(createRunner({ kind: 'local', path: dir })).shell(dir), { cols: 90, rows: 20 });
    terminals.write(id, 'pwd; stty size\n');
    await says(dir);
    await says('20 90');

    terminals.resize(id, { cols: 100, rows: 30 });
    terminals.write(id, 'stty size; exit 3\n');
    await says('30 100');
    await vi.waitFor(() => expect(exit).toBe(3));
  });

  it('reach a server over ssh with a terminal there, in the folder asked for', async () => {
    const ssh = runner(createRunner({ kind: 'ssh', host: 'box.example', path: dir }, { sshBin: FAKE_SSH }));
    const command = ssh.shell(dir);
    expect(command.argv).toContain('-tt');
    expect(command.argv).not.toContain('-T');
    const id = terminals.open(command, { cols: 80, rows: 24 });
    terminals.write(id, 'pwd\n');
    await says(dir);
  });

  it('keep a closed terminal quiet, and refuse a size that is not one', async () => {
    const id = terminals.open({ argv: ['/bin/sh'], cwd: dir }, { cols: 80, rows: 24 });
    terminals.close(id);
    await vi.waitFor(() => expect(exit).toBeDefined());
    expect(() => terminals.write(id, 'x')).not.toThrow(); // input can still be on its way when a shell ends
    expect(() => terminals.open({ argv: ['/bin/sh'] }, { cols: 0, rows: 24 })).toThrow(/size/);
  });
});
