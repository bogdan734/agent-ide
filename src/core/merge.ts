import { gitOut, runGit } from './git';
import type { Runner } from './runner-types';
import type { Lane } from './worktrees';

export type DryRun = { clean: boolean; conflicts: string[] };
export type MergeResult =
  | { merged: true; head: string }
  | { merged: false; reason: 'conflict' | 'base-moved' | 'dirty-base' | 'base-not-checked-out'; conflicts?: string[] };

const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const MERGE_ATTEMPTS = 2; // the second one is the retry after the base moved

/**
 * Previews merging the lane's committed work into its base, in memory: no ref, index or worktree is touched.
 * Advisory: `mergeLane` replays the lane commit by commit, so it can still conflict where this does not.
 */
export async function dryRunMerge(runner: Runner, repoRoot: string, lane: Lane): Promise<DryRun> {
  const flags = ['--write-tree', '--name-only', '--no-messages', '-z'];
  const result = await runGit(runner, repoRoot, ['merge-tree', ...flags, lane.base, lane.branch]);
  const [tree, ...names] = result.stdout.split('\0'); // the tree id, then one NUL-ended name per conflicted file
  // git exits 1 for a conflict and also for a ref it cannot merge: only a printed tree id says it was a real merge
  if ((result.code !== 0 && result.code !== 1) || tree === undefined || !OBJECT_ID.test(tree)) {
    throw new Error(`git merge-tree failed (exit ${result.code}): ${result.stderr.trim()}`);
  }
  return { clean: result.code === 0, conflicts: names.filter((name) => name !== '') };
}

/**
 * Rebases the lane onto its base, then fast-forwards the base to it, so history stays one straight line.
 * The lane's work must be committed. The base branch must be checked out, with no uncommitted changes to
 * tracked files, in the main worktree at `repoRoot`. A refusal or a conflict changes nothing (a conflicting
 * rebase is aborted); `base-moved` leaves the lane rebased onto a base tip that has already moved on.
 */
export async function mergeLane(runner: Runner, repoRoot: string, lane: Lane): Promise<MergeResult> {
  const refusal = await refuseBase(runner, repoRoot, lane);
  if (refusal !== undefined) return { merged: false, reason: refusal };
  if ((await gitOut(runner, lane.path, ['status', '--porcelain'])).trim() !== '') {
    throw new Error(`lane ${lane.id} has uncommitted changes: commit them before merging`);
  }
  for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt++) {
    const conflicts = await rebaseOntoBase(runner, lane);
    if (conflicts !== undefined) return { merged: false, reason: 'conflict', conflicts };
    const forward = await runGit(runner, repoRoot, ['merge', '--ff-only', lane.branch]);
    if (forward.code === 0) return { merged: true, head: (await gitOut(runner, repoRoot, ['rev-parse', 'HEAD'])).trim() };
    // Refused although the lane sits on the base: something else is in the way (an untracked file, say).
    if (await laneHasBase(runner, repoRoot, lane)) {
      throw new Error(`git merge --ff-only failed (exit ${forward.code}): ${forward.stderr.trim()}`);
    }
    // Otherwise the base moved after the rebase: rebase again.
  }
  return { merged: false, reason: 'base-moved' };
}

async function refuseBase(runner: Runner, repoRoot: string, lane: Lane): Promise<'base-not-checked-out' | 'dirty-base' | undefined> {
  const head = await runGit(runner, repoRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (head.code > 1) throw new Error(`git symbolic-ref failed (exit ${head.code}): ${head.stderr.trim()}`); // 1: detached HEAD
  if (head.code !== 0 || head.stdout.trim() !== lane.base) return 'base-not-checked-out';
  const changes = await gitOut(runner, repoRoot, ['status', '--porcelain', '--untracked-files=no']);
  return changes.trim() === '' ? undefined : 'dirty-base';
}

/** Replays the lane on the base tip. On a conflict it returns the files and aborts, so the lane is as it was. */
async function rebaseOntoBase(runner: Runner, lane: Lane): Promise<string[] | undefined> {
  const rebase = await runGit(runner, lane.path, ['rebase', lane.base]);
  if (rebase.code === 0) return undefined;
  const unmerged = (await gitOut(runner, lane.path, ['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0');
  const conflicts = unmerged.filter((name) => name !== '');
  if (conflicts.length === 0) throw new Error(`git rebase failed (exit ${rebase.code}): ${rebase.stderr.trim()}`);
  await gitOut(runner, lane.path, ['rebase', '--abort']);
  return conflicts;
}

async function laneHasBase(runner: Runner, repoRoot: string, lane: Lane): Promise<boolean> {
  const result = await runGit(runner, repoRoot, ['merge-base', '--is-ancestor', lane.base, lane.branch]);
  if (result.code > 1) throw new Error(`git merge-base failed (exit ${result.code}): ${result.stderr.trim()}`);
  return result.code === 0;
}
