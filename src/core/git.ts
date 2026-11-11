import type { ExecResult, Runner } from './runner-types';

/** Runs git in `cwd` and returns the result whatever the exit code; rejects only when git cannot start. */
export function runGit(runner: Runner, cwd: string, args: string[], env?: Record<string, string>): Promise<ExecResult> {
  return runner.exec(['git', ...args], { cwd, env });
}

/** The branch checked out in `cwd`, or undefined when HEAD is detached. */
export async function currentBranch(runner: Runner, cwd: string): Promise<string | undefined> {
  const head = await runGit(runner, cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (head.code === 1) return undefined; // --quiet: exit 1 means HEAD is not a symbolic ref
  if (head.code !== 0) throw new Error(`git symbolic-ref failed (exit ${head.code}): ${head.stderr.trim()}`);
  return head.stdout.trim();
}

/** Runs git in `cwd` and returns stdout; a non-zero exit throws with git's own message. */
export async function gitOut(runner: Runner, cwd: string, args: string[], env?: Record<string, string>): Promise<string> {
  const result = await runGit(runner, cwd, args, env);
  if (result.code !== 0) {
    throw new Error(`git ${args.slice(0, 2).join(' ')} failed (exit ${result.code}): ${result.stderr.trim()}`);
  }
  return result.stdout;
}
