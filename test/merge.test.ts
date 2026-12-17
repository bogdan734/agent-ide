import { existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeLane, rebaseOntoBase } from '../src/core/merge';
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

describe('rebaseOntoBase', () => {
  it('replays the lane commits on the base tip', async () => {
    const lane = await laneWith('a1', { 'a.txt': 'one\nlane\nthree\n' }, 'lane work');
    moveMain({ 'b.txt': 'main\n' });

    expect(await rebaseOntoBase(runner, lane)).toBeUndefined();

    expect(subjects(lane.branch)).toEqual(['lane work', 'main moves on', 'init']);
    expect(repo.read('a.txt', lane.path)).toBe('one\nlane\nthree\n');
    expect(repo.read('b.txt', lane.path)).toBe('main\n'); // the lane now holds what the base gained
    expect(rev('main')).not.toBe(rev(lane.branch)); // nothing has landed
  });

  it('leaves a lane that is on the tip as it is', async () => {
    const lane = await laneWith('a1', { 'a.txt': 'one\nlane\nthree\n' });
    const head = rev(lane.branch);
    expect(await rebaseOntoBase(runner, lane)).toBeUndefined();
    expect(rev(lane.branch)).toBe(head);
  });

  it('on conflict names the files, aborts the rebase and leaves the lane branch unchanged', async () => {
    const lane = await conflictingLane();
    const laneHead = rev(lane.branch);

    const conflicts = await rebaseOntoBase(runner, lane);

    expect([...(conflicts ?? [])].sort()).toEqual(TRACKED);
    expect(rev(lane.branch)).toBe(laneHead);
    expect(repo.git(['status', '--porcelain'], lane.path)).toBe('');
    const rebaseDir = resolve(lane.path, repo.git(['rev-parse', '--git-path', 'rebase-merge'], lane.path).trim());
    expect(existsSync(rebaseDir)).toBe(false);
  });
});

describe('mergeLane', () => {
  it('fast-forwards the base to a lane that sits on it', async () => {
    const lane = await laneWith('a1', { 'a.txt': 'one\nlane\nthree\n' }, 'lane work');

    const result = await mergeLane(runner, repo.dir, lane, rev(lane.branch));

    expect(result).toEqual({ merged: true, head: rev('main') });
    expect(rev('main')).toBe(rev(lane.branch));
    expect(subjects()).toEqual(['lane work', 'init']);
    expect(repo.read('a.txt')).toBe('one\nlane\nthree\n'); // the main worktree follows
  });

  it('refuses with base-moved when the base has commits the lane lacks, and changes nothing', async () => {
    const lane = await laneWith('a1', { 'a.txt': 'one\nlane\nthree\n' });
    const laneHead = rev(lane.branch);
    moveMain({ 'b.txt': 'main\n' });
    const mainHead = rev('main');

    expect(await mergeLane(runner, repo.dir, lane, laneHead)).toEqual({ merged: false, reason: 'base-moved' });

    expect(rev(lane.branch)).toBe(laneHead); // merge never rebases: that is the gate's step
    expect(rev('main')).toBe(mainHead);
  });

  it('a second lane lands after the first once it is rebased onto the new base', async () => {
    const first = await laneWith('a1', { 'a.txt': 'one\nfirst\nthree\n' }, 'first');
    const second = await laneWith('b2', { 'b.txt': 'second\n' }, 'second');
    expect(await mergeLane(runner, repo.dir, first, rev(first.branch))).toMatchObject({ merged: true });
    expect(await mergeLane(runner, repo.dir, second, rev(second.branch))).toEqual({ merged: false, reason: 'base-moved' });

    expect(await rebaseOntoBase(runner, second)).toBeUndefined();
    expect(await mergeLane(runner, repo.dir, second, rev(second.branch))).toMatchObject({ merged: true });

    expect(subjects()).toEqual(['second', 'first', 'init']); // one straight line
    expect(repo.read('a.txt')).toBe('one\nfirst\nthree\n');
    expect(repo.read('b.txt')).toBe('second\n');
  });

  it('refuses a lane that is not what was checked: another commit, or uncommitted work', async () => {
    const lane = await laneWith('a1', { 'a.txt': 'one\nlane\nthree\n' });
    const checked = rev(lane.branch);
    const mainHead = rev('main');

    repo.write('b.txt', 'edited\n', lane.path);
    expect(await mergeLane(runner, repo.dir, lane, checked)).toEqual({ merged: false, reason: 'lane-changed' });
    await wt.commit('a1', 'one more');
    expect(await mergeLane(runner, repo.dir, lane, checked)).toEqual({ merged: false, reason: 'lane-changed' });

    expect(rev('main')).toBe(mainHead);
    expect(await mergeLane(runner, repo.dir, lane, rev(lane.branch))).toMatchObject({ merged: true }); // checked again, it lands
  });

  it('refuses a dirty or wrong-branch main worktree', async () => {
    const lane = await laneWith('a1', { 'a.txt': 'one\nlane\nthree\n' });
    const laneHead = rev(lane.branch);
    const mainHead = rev('main');

    repo.write('b.txt', 'edited, not committed\n');
    expect(await mergeLane(runner, repo.dir, lane, laneHead)).toEqual({ merged: false, reason: 'dirty-base' });
    repo.git(['checkout', '--', 'b.txt']);

    repo.git(['checkout', '-q', '-b', 'other']);
    expect(await mergeLane(runner, repo.dir, lane, laneHead)).toEqual({ merged: false, reason: 'base-not-checked-out' });
    repo.git(['checkout', '-q', '--detach']);
    expect(await mergeLane(runner, repo.dir, lane, laneHead)).toEqual({ merged: false, reason: 'base-not-checked-out' });

    expect(rev(lane.branch)).toBe(laneHead);
    expect(rev('main')).toBe(mainHead);
  });

  it('ignores untracked files in main but reports one that is in the way', async () => {
    const lane = await laneWith('a1', { 'new.txt': 'lane\n' });
    const head = rev(lane.branch);
    repo.write('scratch.txt', 'mine\n');
    repo.write('new.txt', 'mine, same name as the lane\'s file\n');
    await expect(mergeLane(runner, repo.dir, lane, head)).rejects.toThrow(/new\.txt/);
    expect(repo.read('new.txt')).toBe('mine, same name as the lane\'s file\n');

    rmSync(join(repo.dir, 'new.txt'));
    expect(await mergeLane(runner, repo.dir, lane, head)).toMatchObject({ merged: true });
    expect(repo.read('scratch.txt')).toBe('mine\n');
  });

  it('reports base-moved when the base moves just before the fast-forward', async () => {
    const lane = await laneWith('a1', { 'a.txt': 'one\nlane\nthree\n' }, 'lane work');
    const racing: Runner = {
      kind: runner.kind,
      shell: (cwd) => runner.shell(cwd),
      spawn: (cmd, o) => runner.spawn(cmd, o),
      close: () => runner.close(),
      exec: (cmd, o) => {
        if (cmd[1] === 'merge' && cmd.includes('--ff-only')) moveMain({ 'b.txt': 'late\n' }, 'late'); // another merge landing at that moment
        return runner.exec(cmd, o);
      },
    };

    expect(await mergeLane(racing, repo.dir, lane, rev(lane.branch))).toEqual({ merged: false, reason: 'base-moved' });

    expect(subjects()).toEqual(['late', 'init']);
    expect(() => repo.git(['merge-base', '--is-ancestor', lane.branch, 'main'])).toThrow(); // nothing landed
  });
});
