import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { vi } from 'vitest';

/** Keeps the machine's own git config (signing, templates, identity) out of a test. Pair with `vi.unstubAllEnvs()`. */
export function isolateGit(): void {
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_SYSTEM', '/dev/null');
  vi.stubEnv('GIT_AUTHOR_NAME', 'Test');
  vi.stubEnv('GIT_AUTHOR_EMAIL', 'test@example.com');
  vi.stubEnv('GIT_COMMITTER_NAME', 'Test');
  vi.stubEnv('GIT_COMMITTER_EMAIL', 'test@example.com');
}

export type TempRepo = {
  dir: string;
  /** Runs git in the repo, or in `cwd` (a lane worktree, say); returns stdout. */
  git(args: string[], cwd?: string): string;
  write(path: string, text: string, cwd?: string): void;
  read(path: string, cwd?: string): string;
  /** `git add -A` and commit; returns the new HEAD. */
  commitAll(message: string, cwd?: string): string;
  remove(): void;
};

/** A fresh repository on branch main in a temp dir (call `isolateGit()` first). */
export function makeRepo(): TempRepo {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'repo-'));
  const git = (args: string[], cwd = dir): string => execFileSync('git', args, { cwd, encoding: 'utf8' });
  git(['init', '-q', '-b', 'main']);
  return {
    dir,
    git,
    write(path, text, cwd = dir) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), text);
    },
    read: (path, cwd = dir) => readFileSync(join(cwd, path), 'utf8'),
    commitAll(message, cwd = dir) {
      git(['add', '--all'], cwd);
      git(['commit', '-q', '--message', message], cwd);
      return git(['rev-parse', 'HEAD'], cwd).trim();
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
