import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { insideLane } from '../src/core/lane-paths';
import { createRunner, type Runner } from '../src/core/runner';

let base: string; // holds the lane, a sibling that shares its name's start, and a place outside
let lane: string;
let outside: string;
let runner: Runner;

beforeEach(() => {
  base = mkdtempSync(join(realpathSync(tmpdir()), 'lane-paths-'));
  lane = join(base, 'lane');
  outside = join(base, 'outside');
  mkdirSync(join(lane, 'src'), { recursive: true });
  mkdirSync(join(base, 'lane-evil'));
  mkdirSync(outside);
  writeFileSync(join(lane, 'src/a.ts'), 'a');
  writeFileSync(join(outside, 'secret'), 's');
  runner = createRunner({ kind: 'local', path: lane });
});

afterEach(async () => {
  await runner.close();
  rmSync(base, { recursive: true, force: true });
});

const inside = (...paths: string[]) => insideLane(runner, lane, paths);

describe('insideLane', () => {
  it('takes a file that exists and a new file in a folder that exists', async () => {
    expect(await inside(join(lane, 'src/a.ts'))).toBe(true);
    expect(await inside(join(lane, 'src/new.ts'))).toBe(true);
    expect(await inside(join(lane, 'top.ts'))).toBe(true);
  });

  it('takes several paths only when every one of them is inside', async () => {
    expect(await inside(join(lane, 'src/a.ts'), join(lane, 'top.ts'))).toBe(true);
    expect(await inside(join(lane, 'src/a.ts'), join(outside, 'secret'))).toBe(false);
  });

  it('refuses a path outside the lane, even in a folder whose name starts like the lane', async () => {
    expect(await inside(join(outside, 'secret'))).toBe(false);
    expect(await inside(join(base, 'lane-evil/x'))).toBe(false);
  });

  it('refuses a path that climbs out with ..', async () => {
    expect(await inside(join(lane, 'src/../../outside/secret'))).toBe(false);
  });

  it('refuses a link to a file outside, and a file in a linked folder that leads outside', async () => {
    symlinkSync(join(outside, 'secret'), join(lane, 'link'));
    symlinkSync(outside, join(lane, 'out'));
    expect(await inside(join(lane, 'link'))).toBe(false);
    expect(await inside(join(lane, 'out/secret'))).toBe(false);
  });

  it('follows a linked folder that stays inside', async () => {
    symlinkSync(join(lane, 'src'), join(lane, 'alias'));
    expect(await inside(join(lane, 'alias/new.ts'))).toBe(true);
  });

  it("refuses git's own files and the config at the root, and takes a config deeper down", async () => {
    writeFileSync(join(lane, '.git'), 'gitdir: elsewhere');
    mkdirSync(join(lane, 'sub/.git'), { recursive: true });
    expect(await inside(join(lane, '.git'))).toBe(false);
    expect(await inside(join(lane, 'sub/.git/config'))).toBe(false);
    expect(await inside(join(lane, '.cockpit.yml'))).toBe(false);
    expect(await inside(join(lane, 'src/.cockpit.yml'))).toBe(true);
  });

  it('refuses git files and the config however their case is written: a Mac reads both spellings as one file', async () => {
    expect(await inside(join(lane, '.GIT'))).toBe(false);
    expect(await inside(join(lane, '.Cockpit.YML'))).toBe(false);
  });

  it('refuses what it cannot check: a relative path, no path, a folder that does not exist', async () => {
    expect(await inside('src/a.ts')).toBe(false);
    expect(await inside()).toBe(false);
    expect(await inside(join(lane, 'nope/new.ts'))).toBe(false);
  });

  it('refuses a lane that does not exist', async () => {
    expect(await insideLane(runner, join(base, 'gone'), [join(base, 'gone/a.ts')])).toBe(false);
  });
});
