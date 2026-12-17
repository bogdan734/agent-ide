import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listTree, readText, writeText, type ReadResult } from '../src/core/files';
import { createRunner, type Runner } from '../src/core/runner';
import { isolateGit, makeRepo, type TempRepo } from './helpers/repo';

const FAKE_SSH = new URL('./fixtures/fake-ssh.sh', import.meta.url).pathname;

let repo: TempRepo;
let runner: Runner;
let outside: string;

beforeEach(() => {
  isolateGit();
  repo = makeRepo();
  repo.write('a.txt', 'one\n');
  repo.write('src/b.ts', 'export const b = 1;\n');
  repo.write('.gitignore', 'ignored/\n');
  repo.commitAll('init');
  runner = createRunner({ kind: 'local', path: repo.dir });
  outside = mkdtempSync(join(realpathSync(tmpdir()), 'files-outside-'));
});

afterEach(async () => {
  await runner.close();
  repo.remove();
  rmSync(outside, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const text = async (path: string, using: Runner = runner) => {
  const read: ReadResult = await readText(using, repo.dir, path);
  if (!('text' in read)) throw new Error(`${path} was read as binary`);
  return read;
};

describe('listTree', () => {
  it('lists tracked and new files sorted, leaves ignored ones out, and marks what differs from HEAD', async () => {
    repo.write('a.txt', 'two\n');
    repo.write('new.txt', 'n\n');
    repo.write('added.txt', 'a\n');
    repo.git(['add', 'added.txt']);
    repo.write('ignored/x', 'x');
    rmSync(join(repo.dir, 'src/b.ts'));

    expect(await listTree(runner, repo.dir)).toEqual([
      { path: '.gitignore' },
      { path: 'a.txt', change: 'M' },
      { path: 'added.txt', change: 'A' },
      { path: 'new.txt', change: '?' },
      { path: 'src/b.ts', change: 'D' },
    ]);
  });

  it("marks a lane against the point where it left its base, not against what the base got since", async () => {
    repo.git(['checkout', '-q', '-b', 'lane']);
    repo.write('lane.txt', 'l\n');
    repo.commitAll('lane work');
    repo.git(['checkout', '-q', 'main']);
    repo.write('main.txt', 'm\n');
    repo.commitAll('the base moved');
    repo.git(['checkout', '-q', 'lane']);

    const tree = await listTree(runner, repo.dir, 'main');
    expect(tree.filter((entry) => entry.change !== undefined)).toEqual([{ path: 'lane.txt', change: 'A' }]);
  });
});

describe('readText', () => {
  it('gives the text with the id of its content', async () => {
    expect(await text('a.txt')).toEqual({ text: 'one\n', sha: repo.git(['hash-object', 'a.txt']).trim(), truncated: false });
  });

  it('keeps a byte-order mark and CRLF line ends as they are', async () => {
    writeFileSync(join(repo.dir, 'win.txt'), '﻿x\r\ny\r\n');
    expect((await text('win.txt')).text).toBe('﻿x\r\ny\r\n');
  });

  it('says a file with a NUL byte, or one that is not UTF-8, is binary', async () => {
    writeFileSync(join(repo.dir, 'zero.bin'), Buffer.from([1, 0, 2]));
    writeFileSync(join(repo.dir, 'latin1.txt'), Buffer.from([0x63, 0xe9]));
    expect(await readText(runner, repo.dir, 'zero.bin')).toEqual({ binary: true, bytes: 3 });
    expect(await readText(runner, repo.dir, 'latin1.txt')).toEqual({ binary: true, bytes: 2 });
  });

  it('cuts a file longer than the cap and says so', async () => {
    expect(await readText(runner, repo.dir, 'a.txt', { maxBytes: 2 })).toMatchObject({ text: 'on', truncated: true });
  });

  it.each(['../x', '/etc/hosts', 'src/../../x', '.git/config', '.GIT/config', 'src/.git/x', '', 'a//b'])('refuses %j', async (path) => {
    await expect(readText(runner, repo.dir, path)).rejects.toThrow();
  });

  it('refuses links, a folder that leads outside, and one that leads into git', async () => {
    writeFileSync(join(outside, 'secret'), 's\n');
    symlinkSync(join(outside, 'secret'), join(repo.dir, 'link'));
    symlinkSync(join(repo.dir, 'a.txt'), join(repo.dir, 'inner-link'));
    symlinkSync(outside, join(repo.dir, 'out'));
    symlinkSync(join(repo.dir, '.git'), join(repo.dir, 'gitdir'));

    await expect(readText(runner, repo.dir, 'link')).rejects.toThrow(/links are not opened/);
    await expect(readText(runner, repo.dir, 'inner-link')).rejects.toThrow(/links are not opened/);
    await expect(readText(runner, repo.dir, 'out/secret')).rejects.toThrow(/outside the tree/);
    await expect(readText(runner, repo.dir, 'gitdir/config')).rejects.toThrow(/inside git/);
  });

  it('refuses a folder and a file that is not there', async () => {
    mkdirSync(join(repo.dir, 'empty'));
    await expect(readText(runner, repo.dir, 'empty')).rejects.toThrow(/not a file/);
    await expect(readText(runner, repo.dir, 'nope.txt')).rejects.toThrow(/not a file/);
  });
});

describe('writeText', () => {
  it('writes the file when it is still the one that was read, keeps its mode, and leaves no temporary file', async () => {
    chmodSync(join(repo.dir, 'a.txt'), 0o755);
    const { sha } = await writeText(runner, repo.dir, 'a.txt', 'changed\n', (await text('a.txt')).sha);

    expect(readFileSync(join(repo.dir, 'a.txt'), 'utf8')).toBe('changed\n');
    expect(statSync(join(repo.dir, 'a.txt')).mode & 0o777).toBe(0o755);
    expect(sha).toBe(repo.git(['hash-object', 'a.txt']).trim());
    expect(readdirSync(repo.dir).filter((name) => name.startsWith('.agent-ide'))).toEqual([]);
  });

  it('refuses to write over a file that changed, or went, since it was read', async () => {
    const { sha } = await text('a.txt');
    repo.write('a.txt', 'someone else\n');
    await expect(writeText(runner, repo.dir, 'a.txt', 'mine\n', sha)).rejects.toThrow(/changed on disk/);
    expect(readFileSync(join(repo.dir, 'a.txt'), 'utf8')).toBe('someone else\n');

    rmSync(join(repo.dir, 'a.txt'));
    await expect(writeText(runner, repo.dir, 'a.txt', 'mine\n', sha)).rejects.toThrow(/changed on disk/);
    expect(existsSync(join(repo.dir, 'a.txt'))).toBe(false);
  });

  it('does not write outside the tree or into git', async () => {
    writeFileSync(join(outside, 'secret'), 's\n');
    symlinkSync(outside, join(repo.dir, 'out'));
    await expect(writeText(runner, repo.dir, 'out/secret', 'x', repo.git(['hash-object', join(outside, 'secret')]).trim())).rejects.toThrow(/outside the tree/);
    await expect(writeText(runner, repo.dir, '.git/config', 'x', 'any')).rejects.toThrow();
    expect(readFileSync(join(outside, 'secret'), 'utf8')).toBe('s\n');
  });

  it('lists, reads and writes names with spaces, quotes and newlines over ssh', async () => {
    const name = 'a dir/it\'s "quoted"\nand lined.txt';
    repo.write(name, 'x\n');
    const ssh = createRunner({ kind: 'ssh', host: 'box.example', path: repo.dir }, { sshBin: FAKE_SSH });
    try {
      expect((await listTree(ssh, repo.dir)).map((entry) => entry.path)).toContain(name);
      await writeText(ssh, repo.dir, name, 'y\n', (await text(name, ssh)).sha);
      expect(readFileSync(join(repo.dir, name), 'utf8')).toBe('y\n');
    } finally {
      await ssh.close();
    }
  });
});
