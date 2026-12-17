import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shellPath } from '../src/app/main/shell-path';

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

describe('the PATH of the login shell', () => {
  it('is read past whatever the shell prints on the way', () => {
    expect(shellPath(shell('echo welcome\nPATH=/opt/tools:/usr/bin\nshift\neval "$1"'))).toBe('/opt/tools:/usr/bin');
  });

  it('is undefined, and says so, when the shell cannot tell it', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(shellPath(shell('exit 1'))).toBeUndefined();
    expect(shellPath(join(dir, 'nothing'))).toBeUndefined();
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });
});
