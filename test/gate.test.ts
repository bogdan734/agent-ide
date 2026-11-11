import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runGate } from '../src/core/gate';
import { createRunner, type Runner } from '../src/core/runner';
import { createWorktreeManager, type Lane } from '../src/core/worktrees';
import { isolateGit, makeRepo, type TempRepo } from './helpers/repo';

let repo: TempRepo;
let runner: Runner;
let lane: Lane;

beforeEach(async () => {
  isolateGit();
  repo = makeRepo();
  repo.write('a.txt', 'one\n');
  repo.commitAll('init');
  runner = createRunner({ kind: 'local', path: repo.dir });
  lane = await createWorktreeManager(runner, repo.dir).create('a1', 'main');
});

afterEach(async () => {
  await runner.close();
  repo.remove();
  vi.unstubAllEnvs();
});

describe('runGate', () => {
  it('runGate ok on exit 0', async () => {
    const result = await runGate(runner, lane, 'echo hello; sleep 0.3');
    expect(result).toMatchObject({ ok: true, code: 0, tail: 'hello' });
    expect(result.durationMs).toBeGreaterThanOrEqual(250);
  });

  it('runGate returns the tail on failure', async () => {
    const result = await runGate(runner, lane, 'seq 1 300; echo boom >&2; exit 3');
    expect(result).toMatchObject({ ok: false, code: 3 });
    const lines = result.tail.split('\n');
    expect(lines).toHaveLength(200); // the last 200 of 301 lines
    expect(lines[0]).toBe('102');
    expect(lines.at(-1)).toBe('boom');
  });

  it('runGate shows stdout and stderr in the order they were written', async () => {
    const result = await runGate(runner, lane, 'echo first; echo second >&2; echo third');
    expect(result.tail).toBe('first\nsecond\nthird');
  });

  it('runGate timeout returns 124 and leaves no process behind', async () => {
    const result = await runGate(runner, lane, 'sleep 31', { timeoutMs: 300 });
    expect(result).toMatchObject({ ok: false, code: 124 });
    expect(result.durationMs).toBeLessThan(5000);
    await vi.waitFor(() => expect(spawnSync('pgrep', ['-f', '^sleep 31$']).status).toBe(1), { timeout: 3000 }); // 1: none found
  });

  it('runGate runs in the lane worktree', async () => {
    const result = await runGate(runner, lane, 'pwd -P; git branch --show-current');
    expect(result.tail).toBe(`${lane.path}\ncockpit/a1`);
  });

  it('runGate hands the gate text to the shell as written', async () => {
    expect(await runGate(runner, lane, `echo 'a b' | tr a-z A-Z && exit 4`)).toMatchObject({ code: 4, tail: 'A B' });
    expect((await runGate(runner, lane, 'echo one\necho two')).tail).toBe('one\ntwo');
  });

  it('runGate refuses an empty gate instead of passing', async () => {
    await expect(runGate(runner, lane, '  ')).rejects.toThrow(/empty/);
  });
});
