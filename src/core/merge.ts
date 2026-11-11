import { currentBranch, gitOut, runGit } from './git';
import type { Runner } from './runner-types';
import type { Lane } from './worktrees';

/**
 * Why a merge did not land. `mergeLane` gives the last four; the cockpit adds `conflict` and `gate-failed` when it
 * gates the lane again on a moved base and that rebase or gate does not pass.
 */
export type MergeResult =
  | { merged: true; head: string }
  | {
      merged: false;
      reason: 'conflict' | 'gate-failed' | 'base-moved' | 'lane-changed' | 'dirty-base' | 'base-not-checked-out';
      conflicts?: string[];
    };

/**
 * Fast-forwards the base to the lane, so history stays one straight line. The lane has to be exactly what was checked:
 * clean, at the commit `checkedHead`, and already rebased onto the base (`rebaseOntoBase`). The base branch must be
 * checked out, with no uncommitted changes to tracked files, in the main worktree at `repoRoot`. A refusal changes nothing.
 * `base-moved` means the base has commits the lane lacks, `lane-changed` that it is not what was checked.
 */
export async function mergeLane(runner: Runner, repoRoot: string, lane: Lane, checkedHead: string): Promise<MergeResult> {
  const refusal = await refuseBase(runner, repoRoot, lane);
  if (refusal !== undefined) return { merged: false, reason: refusal };
  const clean = (await gitOut(runner, lane.path, ['status', '--porcelain'])).trim() === '';
  if (!clean || (await gitOut(runner, lane.path, ['rev-parse', 'HEAD'])).trim() !== checkedHead) {
    return { merged: false, reason: 'lane-changed' };
  }
  const forward = await runGit(runner, repoRoot, ['merge', '--ff-only', lane.branch]);
  if (forward.code === 0) return { merged: true, head: (await gitOut(runner, repoRoot, ['rev-parse', 'HEAD'])).trim() };
  // Refused although the lane sits on the base: something else is in the way (an untracked file, say).
  if (await laneHasBase(runner, repoRoot, lane)) {
    throw new Error(`git merge --ff-only failed (exit ${forward.code}): ${forward.stderr.trim()}`);
  }
  return { merged: false, reason: 'base-moved' };
}

async function refuseBase(runner: Runner, repoRoot: string, lane: Lane): Promise<'base-not-checked-out' | 'dirty-base' | undefined> {
  if ((await currentBranch(runner, repoRoot)) !== lane.base) return 'base-not-checked-out';
  const changes = await gitOut(runner, repoRoot, ['status', '--porcelain', '--untracked-files=no']);
  return changes.trim() === '' ? undefined : 'dirty-base';
}

/**
 * Replays the lane on the base tip; the lane's work must be committed. On a conflict it returns the files and aborts,
 * so the lane is as it was.
 */
export async function rebaseOntoBase(runner: Runner, lane: Lane): Promise<string[] | undefined> {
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
