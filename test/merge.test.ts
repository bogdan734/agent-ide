import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dryRunMerge, mergeLane } from '../src/core/merge';
import { createRunner, type Runner } from '../src/core/runner';
import { createWorktreeManager, type Lane, type WorktreeManager } from '../src/core/worktrees';
import { isolateGit, makeRepo, type TempRepo } from './helpers/repo';

// Names that a quoting git would mangle (space, non-ASCII) are in the repo on purpose.
const TRACKED = ['a.txt', 'b.txt', 'sp ace.txt', 'файл.txt'];

let repo: TempRepo;
let runner: Runner;
let wt: WorktreeManager;

beforeEach(() => {
  isolateGit();
  repo = makeRepo();
  repo.write('a.txt', 'one\ntwo\nthree\n');
  repo.write('b.txt', 'b\n');
  repo.write('sp ace.txt', 'x\n');
  repo.write('файл.txt', 'x\n');
  repo.commitAll('init');
  runner = createRunner({ kind: 'local', path: repo.dir });
  wt = createWorktreeManager(runner, repo.dir);
});

afterEach(async () => {
  await runner.close();
  repo.remove();
  vi.unstubAllEnvs();
});

/** A lane forked from main with one commit of its own. */
async function laneWith(id: string, files: Record<string, string>, message = `work of ${id}`): Promise<Lane> {
  const lane = await wt.create(id, 'main');
  for (const [path, text] of Object.entries(files)) repo.write(path, text, lane.path);
  await wt.commit(id, message);
  return lane;
}

/** Main commits after the lane forked. */
function moveMain(files: Record<string, string>, message = 'main moves on'): void {
  for (const [path, text] of Object.entries(files)) repo.write(path, text);
  repo.commitAll(message);
}

/** Lane and main edit the same lines of three files, and disagree about b.txt (deleted against edited). */
async function conflictingLane(): Promise<Lane> {
  const lane = await wt.create('a1', 'main');
  repo.write('a.txt', 'one\nlane\nthree\n', lane.path);
  repo.write('sp ace.txt', 'lane\n', lane.path);
  repo.write('файл.txt', 'lane\n', lane.path);
  rmSync(join(lane.path, 'b.txt'));
  await wt.commit('a1', 'lane work');
  moveMain({ 'a.txt': 'one\nmain\nthree\n', 'sp ace.txt': 'main\n', 'файл.txt': 'main\n', 'b.txt': 'edited\n' });
  return lane;
}

const rev = (ref: string): string => repo.git(['rev-parse', ref]).trim();
const subjects = (ref = 'main'): string[] => repo.git(['log', '--format=%s', ref]).trim().split('\n');

describe('dryRunMerge', () => {
  it('dryRun is clean when lanes touch different files', async () => {
    const lane = await laneWith('a1', { 'a.txt': 'one\nlane\nthree\n' });
    moveMain({ 'b.txt': 'main\n' });
    expect(await dryRunMerge(runner, repo.dir, lane)).toEqual({ clean: true, conflicts: [] });
  });

  it('dryRun lists conflicting files for same-line edits', async () => {
    const lane = await conflictingLane();
    const result = await dryRunMerge(runner, repo.dir, lane);
    expect(result.clean).toBe(false);
    expect([...result.conflicts].sort()).toEqual(TRACKED);
  });

  it('dryRun leaves HEAD, index and worktrees untouched', async () => {
    const lane = await conflictingLane();
    const indexOf = (cwd: string) => readFileSync(resolve(cwd, repo.git(['rev-parse', '--git-path', 'index'], cwd).trim()));
    const snapshot = () => ({
      refs: repo.git(['for-each-ref']),
      mainIndex: indexOf(repo.dir),
      laneIndex: indexOf(lane.path),
      mainFiles: TRACKED.map((path) => repo.read(path)),
      laneFile: repo.read('a.txt', lane.path),
      merging: existsSync(join(repo.dir, '.git/MERGE_HEAD')),
    });
    const before = snapshot();
    await dryRunMerge(runner, repo.dir, lane);
    expect(snapshot()).toEqual(before);
    expect(repo.git(['status', '--porcelain'])).toBe('');
    expect(repo.git(['status', '--porcelain'], lane.path)).toBe('');
  });

  it('dryRun reports an unknown ref as an error, not as a conflict', async () => {
    const lane = await laneWith('a1', { 'a.txt': 'one\nlane\nthree\n' });
    await expect(dryRunMerge(runner, repo.dir, { ...lane, base: 'no-such-branch' })).rejects.toThrow(/merge-tree failed/);
  });
});

describe('mergeLane', () => {
  it('mergeLane rebases then fast-forwards base', async () => {
    const lane = await laneWith('a1', { 'a.txt': 'one\nlane\nthree\n' }, 'lane work');
    const original = rev(lane.branch);
    moveMain({ 'b.txt': 'main\n' });

    const result = await mergeLane(runner, repo.dir, lane);

    expect(result).toEqual({ merged: true, head: rev('main') });
    expect(rev('main')).not.toBe(original); // the commit was replayed on the new base
    expect(rev(lane.branch)).toBe(rev('main'));
    expect(subjects()).toEqual(['lane work', 'main moves on', 'init']);
    expect(repo.read('a.txt')).toBe('one\nlane\nthree\n'); // the main worktree follows
    expect(repo.read('b.txt')).toBe('main\n');
  });

  it('mergeLane on conflict aborts the rebase and leaves the lane branch unchanged', async () => {
    const lane = await conflictingLane();
    const laneHead = rev(lane.branch);
    const mainHead = rev('main');

    const result = await mergeLane(runner, repo.dir, lane);

    expect(result).toMatchObject({ merged: false, reason: 'conflict' });
    expect([...(result.merged ? [] : (result.conflicts ?? []))].sort()).toEqual(TRACKED);
    expect(rev(lane.branch)).toBe(laneHead);
    expect(rev('main')).toBe(mainHead);
    expect(repo.git(['status', '--porcelain'], lane.path)).toBe('');
    const rebaseDir = resolve(lane.path, repo.git(['rev-parse', '--git-path', 'rebase-merge'], lane.path).trim());
    expect(existsSync(rebaseDir)).toBe(false);
  });

  it('mergeLane refuses a dirty or wrong-branch main worktree', async () => {
    const lane = await laneWith('a1', { 'a.txt': 'one\nlane\nthree\n' });
    const laneHead = rev(lane.branch);
    const mainHead = rev('main');

    repo.write('b.txt', 'edited, not committed\n');
    expect(await mergeLane(runner, repo.dir, lane)).toEqual({ merged: false, reason: 'dirty-base' });
    repo.git(['checkout', '--', 'b.txt']);

    repo.git(['checkout', '-q', '-b', 'other']);
    expect(await mergeLane(runner, repo.dir, lane)).toEqual({ merged: false, reason: 'base-not-checked-out' });
    repo.git(['checkout', '-q', '--detach']);
    expect(await mergeLane(runner, repo.dir, lane)).toEqual({ merged: false, reason: 'base-not-checked-out' });

    expect(rev(lane.branch)).toBe(laneHead); // a refusal rebases nothing
    expect(rev('main')).toBe(mainHead);
  });

  it('a second lane merges after the first, rebased onto the new base', async () => {
    const first = await laneWith('a1', { 'a.txt': 'one\nfirst\nthree\n' }, 'first');
    const second = await laneWith('b2', { 'b.txt': 'second\n' }, 'second');

    expect(await mergeLane(runner, repo.dir, first)).toMatchObject({ merged: true });
    expect(await mergeLane(runner, repo.dir, second)).toMatchObject({ merged: true });

    expect(subjects()).toEqual(['second', 'first', 'init']); // one straight line
    expect(repo.read('a.txt')).toBe('one\nfirst\nthree\n');
    expect(repo.read('b.txt')).toBe('second\n');
    repo.git(['merge-base', '--is-ancestor', first.branch, second.branch]); // throws unless the second was rebased on the first
  });

  it('mergeLane ignores untracked files in main but reports one that is in the way', async () => {
    const lane = await laneWith('a1', { 'new.txt': 'lane\n' });
    repo.write('scratch.txt', 'mine\n');
    repo.write('new.txt', 'mine, same name as the lane\'s file\n');
    await expect(mergeLane(runner, repo.dir, lane)).rejects.toThrow(/new\.txt/);
    expect(repo.read('new.txt')).toBe('mine, same name as the lane\'s file\n');

    rmSync(join(repo.dir, 'new.txt'));
    expect(await mergeLane(runner, repo.dir, lane)).toMatchObject({ merged: true });
    expect(repo.read('scratch.txt')).toBe('mine\n');
  });

  it('mergeLane refuses a lane with uncommitted work', async () => {
    const lane = await wt.create('a1', 'main');
    repo.write('a.txt', 'edited\n', lane.path);
    await expect(mergeLane(runner, repo.dir, lane)).rejects.toThrow(/uncommitted/);
  });

  describe('when the base moves under it', () => {
    /** Runs `before` ahead of every fast-forward, as another merge landing at that moment would. */
    function racing(before: () => void): Runner {
      return {
        kind: runner.kind,
        spawn: (cmd, o) => runner.spawn(cmd, o),
        close: () => runner.close(),
        exec: (cmd, o) => {
          if (cmd[1] === 'merge' && cmd.includes('--ff-only')) before();
          return runner.exec(cmd, o);
        },
      };
    }

    it('mergeLane retries once and rebases onto the new tip', async () => {
      const lane = await laneWith('a1', { 'a.txt': 'one\nlane\nthree\n' }, 'lane work');
      let moves = 0;
      const result = await mergeLane(racing(() => moves++ === 0 && moveMain({ 'b.txt': 'late\n' }, 'late')), repo.dir, lane);
      expect(result).toMatchObject({ merged: true });
      expect(subjects()).toEqual(['lane work', 'late', 'init']);
    });

    it('mergeLane gives up with base-moved when the base keeps moving', async () => {
      const lane = await laneWith('a1', { 'a.txt': 'one\nlane\nthree\n' }, 'lane work');
      let moves = 0;
      const result = await mergeLane(racing(() => moveMain({ 'b.txt': `late ${moves}\n` }, `late ${moves++}`)), repo.dir, lane);
      expect(result).toEqual({ merged: false, reason: 'base-moved' });
      expect(subjects()).toEqual(['late 1', 'late 0', 'init']);
      expect(() => repo.git(['merge-base', '--is-ancestor', lane.branch, 'main'])).toThrow(); // nothing landed
    });
  });
});
