import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const KEPT = 10;

/** The workspaces opened last, newest first: paths and ssh:// urls, nothing else. */
export interface Recents {
  list(): string[];
  add(workspace: string): void;
}

export function fileRecents(path: string): Recents {
  const list = (): string[] => {
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    let found: unknown;
    try {
      found = JSON.parse(text);
    } catch {
      found = undefined;
    }
    if (!Array.isArray(found) || !found.every((entry) => typeof entry === 'string')) throw new Error(`${path} is not a list of workspaces: delete it`);
    return found as string[];
  };
  return {
    list,
    add(workspace) {
      const next = [workspace, ...list().filter((entry) => entry !== workspace)].slice(0, KEPT);
      mkdirSync(dirname(path), { recursive: true });
      const temp = `${path}.tmp`;
      writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      renameSync(temp, path);
    },
  };
}
