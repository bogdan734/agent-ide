import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shellVariables } from '../src/app/main/shell-env';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'shell-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A stand-in for the login shell: it prints noise, as an rc file may, then runs what it is given. */
function shell(body: string): string {
  const path = join(dir, 'shell');
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

describe('the variables of the login shell', () => {
  it('are read past whatever the shell prints on the way, whole, newlines and equals signs included', () => {
    const read = shellVariables(shell("echo welcome\nexport PATH=/opt/tools:/usr/bin:/bin KEY='a=b' LINES='one\ntwo'\nshift\neval \"$1\""));
    expect(read).toMatchObject({ PATH: '/opt/tools:/usr/bin:/bin', KEY: 'a=b', LINES: 'one\ntwo' });
  });

  it('are undefined, and it says so, when the shell cannot tell them', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(shellVariables(shell('exit 1'))).toBeUndefined();
    expect(shellVariables(join(dir, 'nothing'))).toBeUndefined();
    expect(shellVariables(shell('echo no marker'))).toBeUndefined();
    expect(logged).toHaveBeenCalledTimes(3);
    logged.mockRestore();
  });

  it('never reach the log, also when the shell fails after printing them', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(shellVariables(shell('printf "\\0::env::\\0KEY=sk-very-secret\\0"; exit 3'))).toBeUndefined();
    expect(inspect(logged.mock.calls, { depth: 5 })).not.toContain('sk-very-secret');
    logged.mockRestore();
  });
});
