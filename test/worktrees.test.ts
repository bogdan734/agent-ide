import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRunner, type Runner } from '../src/core/runner';
import { createWorktreeManager, type FileChange, type WorktreeManager } from '../src/core/worktrees';
import { isolateGit, makeRepo, type TempRepo } from './helpers/repo';

let repo: TempRepo;
let runner: Runner;
let wt: WorktreeManager;
let baseHead: string;

beforeEach(() => {
  isolateGit();
  repo = makeRepo();
  repo.write('a.txt', 'one\n');
  baseHead = repo.commitAll('init');
  runner = createRunner({ kind: 'local', path: repo.dir });
  wt = createWorktreeManager(runner, repo.dir);
});

afterEach(async () => {
  await runner.close();
  repo.remove();
  vi.unstubAllEnvs();
});

const byPath = (changes: FileChange[]) => Object.fromEntries(changes.map((c) => [c.path, c]));

describe('create, list, remove', () => {
  it('create makes branch cockpit/<id> and a worktree at base', async () => {
    const lane = await wt.create('a1', 'main');
    expect(lane).toEqual({ id: 'a1', branch: 'cockpit/a1', path: `${repo.dir}/.cockpit/worktrees/a1`, base: 'main' });
    expect(repo.git(['rev-parse', 'cockpit/a1']).trim()).toBe(baseHead);
    expect(repo.read('a.txt', lane.path)).toBe('one\n');
  });

  it('create rejects duplicate ids and ids with separators or ..', async () => {
    await wt.create('a1', 'main');
    await expect(wt.create('a1', 'main')).rejects.toThrow(/already exists/);
    for (const bad of ['a/b', '..', '../x', 'A1', '', '-x', 'a.b', 'a'.repeat(33)]) {
      await expect(wt.create(bad, 'main')).rejects.toThrow(/invalid lane id/);
    }
  });

  it('create rejects a base that is missing, is HEAD, or could be read as an option', async () => {
    await expect(wt.create('b2', 'no-such-branch')).rejects.toThrow(/unknown base/);
    await expect(wt.create('b3', 'HEAD')).rejects.toThrow(/not HEAD/);
    await expect(wt.create('b4', '--upload-pack=x')).rejects.toThrow(/invalid base/);
  });

  it('create and remove can run many times at once', async () => {
    const ids = ['a1', 'b2', 'c3', 'd4', 'e5', 'f6'];
    const lanes = await Promise.all(ids.map((id) => wt.create(id, 'main'))); // each one writes .git/config
    expect(lanes.map((lane) => lane.id)).toEqual(ids);
    expect((await wt.list()).map((lane) => lane.id)).toEqual(ids);
    await Promise.all(ids.map((id) => wt.remove(id, { deleteBranch: true })));
    expect(await wt.list()).toEqual([]);
  });

  it('create adds .cockpit/ and node_modules/, which a check may install in a lane, to .git/info/exclude once', async () => {
    const exclude = join(repo.dir, '.git/info/exclude');
    writeFileSync(exclude, '*.log'); // no trailing newline: the entry must not be glued to it
    await wt.create('a1', 'main');
    await wt.create('b2', 'main');
    const lines = readFileSync(exclude, 'utf8').split('\n');
    expect(lines).toContain('*.log');
    expect(lines.filter((line) => line === '.cockpit/')).toHaveLength(1);
    expect(lines.filter((line) => line === 'node_modules/')).toHaveLength(1);
    expect(repo.git(['status', '--porcelain'])).toBe('');
  });

  it('list returns only cockpit lanes', async () => {
    const b2 = await wt.create('b2', 'main');
    const a1 = await wt.create('a1', 'main');
    const other = `${repo.dir}-other`;
    repo.git(['worktree', 'add', '-q', '-b', 'feature', other]);
    try {
      expect(await wt.list()).toEqual([a1, b2]); // sorted by id; the feature worktree is not ours
    } finally {
      repo.git(['worktree', 'remove', '--force', other]);
    }
  });

  it('lists numbered lanes in the order of their numbers, the order they were asked for in', async () => {
    for (const id of ['q10-1', 'q2-1b', 'q2-1']) await wt.create(id, 'main');
    expect((await wt.list()).map((lane) => lane.id)).toEqual(['q2-1', 'q2-1b', 'q10-1']);
  });

  it('create keeps a note about the lane that a new manager lists back, as after a restart', async () => {
    const note = { agent: 'claude', task: 'fix the "login" bug; keep \\ # and ünï 日本', claims: ['src/auth', 'docs/a b.md'] };
    const a1 = await wt.create('a1', 'main', note);
    const b2 = await wt.create('b2', 'main'); // no note
    expect(a1.note).toEqual(note);

    const fresh = createWorktreeManager(runner, repo.dir);
    expect(await fresh.list()).toEqual([a1, b2]);
    expect((await fresh.list())[1]?.note).toBeUndefined();
  });

  it('list fails loudly on a note it cannot read', async () => {
    await wt.create('a1', 'main', { agent: 'claude', task: 't', claims: [] });
    repo.git(['config', '--local', 'branch.cockpit/a1.cockpit-note', '{"agent": 7}']);
    await expect(wt.list()).rejects.toThrow(/a1.*cockpit-note/);
  });

  it('remove deletes the directory and optionally the branch', async () => {
    const a1 = await wt.create('a1', 'main');
    const b2 = await wt.create('b2', 'main');
    await wt.remove('a1');
    expect(existsSync(a1.path)).toBe(false);
    expect(repo.git(['rev-parse', '--verify', '--quiet', 'cockpit/a1']).trim()).toBe(baseHead);
    expect(await wt.list()).toEqual([b2]);
    await wt.remove('b2', { deleteBranch: true });
    expect(existsSync(b2.path)).toBe(false);
    expect(() => repo.git(['rev-parse', '--verify', '--quiet', 'cockpit/b2'])).toThrow();
    expect(() => repo.git(['config', '--get', 'branch.cockpit/b2.cockpit-base'])).toThrow();
    await expect(wt.remove('b2')).rejects.toThrow(/no such lane/);
  });
});

describe('diff and files', () => {
  it('diff reports added, modified, deleted and renamed files with patches', async () => {
    const body = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n') + '\n';
    repo.write('b.txt', 'to delete\n');
    repo.write('old-name.txt', body);
    repo.commitAll('more files');
    const lane = await wt.create('a1', 'main');
    repo.write('a.txt', 'one\ntwo\n', lane.path);
    rmSync(join(lane.path, 'b.txt'));
    repo.write('c.txt', 'new\n', lane.path);
    renameSync(join(lane.path, 'old-name.txt'), join(lane.path, 'new-name.txt'));
    repo.write('new-name.txt', body.replace('line 3\n', 'line three\n'), lane.path);

    const changes = byPath(await wt.diff('a1'));
    expect(Object.keys(changes).sort()).toEqual(['a.txt', 'b.txt', 'c.txt', 'new-name.txt']);
    expect(changes['a.txt']).toMatchObject({ status: 'M' });
    expect(changes['a.txt']?.patch).toContain('+two');
    expect(changes['b.txt']).toMatchObject({ status: 'D' });
    expect(changes['b.txt']?.patch).toContain('deleted file mode');
    expect(changes['c.txt']).toMatchObject({ status: 'A' });
    expect(changes['c.txt']?.patch).toContain('+new');
    expect(changes['new-name.txt']).toMatchObject({ status: 'R', oldPath: 'old-name.txt' });
    expect(changes['new-name.txt']?.patch).toContain('rename from old-name.txt');
  });

  it('diff includes untracked files and agent-made commits, and leaves the lane index alone', async () => {
    const lane = await wt.create('a1', 'main');
    repo.write('x.txt', 'committed by the agent\n', lane.path);
    repo.commitAll('agent commit', lane.path);
    repo.write('u.txt', 'untracked\n', lane.path);
    expect(Object.keys(byPath(await wt.diff('a1'))).sort()).toEqual(['u.txt', 'x.txt']);

    repo.write('u.txt', 'untracked, then edited\n', lane.path);
    expect(byPath(await wt.diff('a1'))['u.txt']?.patch).toContain('+untracked, then edited'); // each call looks again
    expect(repo.git(['diff', '--cached', '--name-only'], lane.path)).toBe(''); // nothing was staged
    expect(repo.git(['status', '--porcelain'], lane.path).trim()).toBe('?? u.txt');
  });

  it('diff can run many times at once on one lane without the runs disturbing each other', async () => {
    const lane = await wt.create('a1', 'main');
    repo.write('new.txt', 'brand new\n', lane.path); // untracked: only the staged copy of the index knows it
    repo.write('a.txt', 'changed\n', lane.path);
    for (let round = 0; round < 5; round++) {
      const runs = await Promise.all(Array.from({ length: 8 }, () => wt.diff('a1')));
      for (const changes of runs) expect(changes.map((change) => change.path).sort()).toEqual(['a.txt', 'new.txt']);
    }
  });

  it('diff is empty for a fresh lane and follows the base branch that moved on', async () => {
    const lane = await wt.create('a1', 'main');
    expect(await wt.diff('a1')).toEqual([]);
    repo.write('later.txt', 'main moved\n');
    repo.commitAll('main moves on'); // the lane forked earlier: that is not the lane's change
    expect(await wt.diff('a1')).toEqual([]);
    expect(lane.base).toBe('main');
  });

  it('fileAt returns base and lane contents', async () => {
    repo.write('b.txt', 'to delete\n');
    repo.commitAll('b');
    const lane = await wt.create('a1', 'main');
    repo.write('a.txt', 'one\ntwo\n', lane.path);
    repo.write('c.txt', 'new\n', lane.path);
    rmSync(join(lane.path, 'b.txt'));
    expect(await wt.fileAt('a1', 'a.txt', 'base')).toBe('one\n');
    expect(await wt.fileAt('a1', 'a.txt', 'lane')).toBe('one\ntwo\n');
    expect(await wt.fileAt('a1', 'c.txt', 'base')).toBe(''); // added in the lane: nothing on the base side
    expect(await wt.fileAt('a1', 'c.txt', 'lane')).toBe('new\n');
    expect(await wt.fileAt('a1', 'b.txt', 'base')).toBe('to delete\n');
    expect(await wt.fileAt('a1', 'b.txt', 'lane')).toBe(''); // deleted in the lane
  });

  it('fileAt refuses paths that leave the worktree', async () => {
    await wt.create('a1', 'main');
    for (const bad of ['../escape', '/etc/passwd', 'a/../../b', '']) {
      await expect(wt.fileAt('a1', bad, 'lane')).rejects.toThrow(/invalid path/);
    }
  });
});

describe('commit', () => {
  it('commit makes one commit and flags empty when nothing changed', async () => {
    const lane = await wt.create('a1', 'main');
    expect(await wt.commit('a1', 'nothing yet')).toEqual({ head: baseHead, empty: true });
    repo.write('x.txt', 'work\n', lane.path);
    const made = await wt.commit('a1', 'add x\n\nwith a body');
    expect(made.empty).toBe(false);
    expect(made.head).not.toBe(baseHead);
    expect(repo.git(['rev-list', '--count', 'main..cockpit/a1']).trim()).toBe('1');
    expect(repo.git(['log', '-1', '--format=%B', 'cockpit/a1']).trim()).toBe('add x\n\nwith a body');
    expect(await wt.commit('a1', 'again')).toEqual({ head: made.head, empty: true });
  });
});
