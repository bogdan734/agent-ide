import { existsSync, lstatSync, mkdtempSync, readlinkSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRunner, type Runner } from '../src/core/runner';
import { withRepoLock } from '../src/core/repo-lock';
import { isolateGit, makeRepo, type TempRepo } from './helpers/repo';

let repo: TempRepo;
let runner: Runner;
let lockPath: string;

beforeEach(() => {
  isolateGit();
  repo = makeRepo();
  repo.write('a.txt', 'one\n');
  repo.commitAll('init');
  runner = createRunner({ kind: 'local', path: repo.dir });
  lockPath = join(repo.dir, '.git', 'cockpit-merge.lock');
});

afterEach(async () => {
  await runner.close();
  repo.remove();
  vi.unstubAllEnvs();
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const taken = (): boolean => {
  try {
    return lstatSync(lockPath).isSymbolicLink();
  } catch {
    return false;
  }
};

describe('withRepoLock', () => {
  it('runs the task with the lock held, gives back its value and then the lock', async () => {
    const seen: boolean[] = [];

    const value = await withRepoLock(runner, repo.dir, async () => {
      seen.push(taken());
      return 42;
    });

    expect(value).toBe(42);
    expect(seen).toEqual([true]);
    expect(taken()).toBe(false);
  });

  it('lets one holder at a time in, in the order they asked', async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const first = withRepoLock(runner, repo.dir, async () => {
      order.push('first in');
      await held;
      order.push('first out');
    });
    await vi.waitFor(() => expect(order).toEqual(['first in']));

    const second = withRepoLock(runner, repo.dir, async () => void order.push('second in'));
    await sleep(400); // plenty of polls
    expect(order).toEqual(['first in']);

    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['first in', 'first out', 'second in']);
  });

  it('gives up with a message when the lock stays taken, and leaves the holder alone', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const first = withRepoLock(runner, repo.dir, () => held);
    await vi.waitFor(() => expect(taken()).toBe(true));
    const before = readlinkSync(lockPath);

    await expect(withRepoLock(runner, repo.dir, async () => 'never', { waitMs: 300 })).rejects.toThrow(/another cockpit/);

    expect(readlinkSync(lockPath)).toBe(before);
    release();
    await first;
    expect(taken()).toBe(false);
  });

  it('breaks a lock its holder left behind more than two minutes ago', async () => {
    symlinkSync('crashed-cockpit@1', lockPath); // taken at second 1 of 1970

    expect(await withRepoLock(runner, repo.dir, async () => 'ran')).toBe('ran');

    expect(taken()).toBe(false);
  });

  it('does not break a fresh lock', async () => {
    symlinkSync(`other-cockpit@${Math.floor(Date.now() / 1000)}`, lockPath);

    await expect(withRepoLock(runner, repo.dir, async () => 'never', { waitMs: 300 })).rejects.toThrow(/another cockpit/);

    expect(readlinkSync(lockPath)).toMatch(/^other-cockpit@/);
  });

  it('gives the lock back when the task throws, and throws what the task threw', async () => {
    await expect(
      withRepoLock(runner, repo.dir, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(taken()).toBe(false);
  });

  it('leaves alone a lock that another holder has taken over meanwhile', async () => {
    await withRepoLock(runner, repo.dir, async () => {
      rmSync(lockPath); // this holder was too slow: its lock went stale and someone else took it
      symlinkSync(`successor@${Math.floor(Date.now() / 1000)}`, lockPath);
    });

    expect(readlinkSync(lockPath)).toMatch(/^successor@/);
  });

  it('refuses a directory that is not a git repository, and takes no lock there', async () => {
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'plain-'));
    const plain = createRunner({ kind: 'local', path: dir });
    try {
      await expect(withRepoLock(plain, dir, async () => 'never')).rejects.toThrow(/merge lock/);
      expect(existsSync(join(dir, 'cockpit-merge.lock'))).toBe(false);
    } finally {
      await plain.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
