import { randomUUID } from 'node:crypto';
import type { Runner } from './runner-types';

const STALE_SECONDS = 120; // a merge takes seconds: a lock this old was left by a cockpit that died holding it
const POLL_MS = 100;
const WAIT_MS = 30_000;
const BUSY = 1;

// The lock is a symlink in the repository's common git dir whose target text says who took it and when:
// `<token>@<epoch seconds>`. Creating a symlink is atomic and fails if the name exists, and the text needs no second
// write, so there is no moment at which a lock exists without its time. It is made on the machine that holds the
// repository, so every cockpit on that repository meets at it, whichever process or computer it runs on.
const LOCK_PATH = 'dir=$(git rev-parse --git-common-dir) || exit 2; dir=$(cd "$dir" && pwd -P) || exit 2; lock=$dir/cockpit-merge.lock';
const ACQUIRE = [
  LOCK_PATH,
  'now=$(date +%s)',
  'ln -s "$1@$now" "$lock" 2>/dev/null && exit 0',
  'since=$(readlink "$lock" 2>/dev/null); since=${since##*@}',
  `case $since in ''|*[!0-9]*) exit ${BUSY} ;; esac`, // released meanwhile, or not ours to judge: ask again
  `[ $((now - since)) -gt "$2" ] || exit ${BUSY}`,
  // Two cockpits breaking the same stale lock at the same instant could both end up holding it; the fast-forward is
  // still safe then, because git refuses one that is not a fast-forward.
  'rm -f "$lock"',
  `ln -s "$1@$now" "$lock" 2>/dev/null && exit 0; exit ${BUSY}`,
].join('\n');
// Gives the lock back only if it is still ours: after a stale break it may be someone else's.
const RELEASE = [LOCK_PATH, 'case $(readlink "$lock" 2>/dev/null) in "$1@"*) rm -f "$lock" ;; esac'].join('\n');

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function script(runner: Runner, repoRoot: string, source: string, ...args: string[]): Promise<{ code: number; stderr: string }> {
  const { code, stderr } = await runner.exec(['sh', '-c', source, 'sh', ...args], { cwd: repoRoot });
  return { code, stderr };
}

/**
 * Runs `task` while holding the repository's merge lock, which every cockpit on that repository takes before it moves
 * the base branch. It waits for a holder up to `waitMs` (30 s) and then rejects; a lock older than two minutes is
 * taken over. A task's own failure is what rejects when the task fails.
 */
export async function withRepoLock<T>(runner: Runner, repoRoot: string, task: () => Promise<T>, o: { waitMs?: number } = {}): Promise<T> {
  const token = randomUUID();
  const waitMs = o.waitMs ?? WAIT_MS;
  const deadline = Date.now() + waitMs;
  for (;;) {
    const taken = await script(runner, repoRoot, ACQUIRE, token, String(STALE_SECONDS));
    if (taken.code === 0) break;
    if (taken.code !== BUSY) throw new Error(`taking the merge lock failed (exit ${taken.code}): ${taken.stderr.trim()}`);
    if (Date.now() >= deadline) throw new Error(`another cockpit has held this repository's merge lock for over ${Math.round(waitMs / 1000)} s: try again`);
    await sleep(POLL_MS);
  }
  let value: T;
  try {
    value = await task();
  } catch (error) {
    await script(runner, repoRoot, RELEASE, token).catch(() => undefined); // the task's error is the one to report; a lock left behind goes stale
    throw error;
  }
  const given = await script(runner, repoRoot, RELEASE, token);
  if (given.code !== 0) throw new Error(`giving back the merge lock failed (exit ${given.code}): ${given.stderr.trim()}`);
  return value;
}
