import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Which `.cockpit.yml` the person trusted for which workspace: the config's fingerprint, never the config itself. */
export interface TrustStore {
  has(workspace: string, fingerprint: string): boolean;
  /** Replaces what was trusted for that workspace before. */
  add(workspace: string, fingerprint: string): void;
}

/** One small JSON file, `{ "<workspace>": "<fingerprint>" }`, read on every call so a second window sees what the first trusted. */
export function fileTrustStore(path: string): TrustStore {
  const read = (): Record<string, string> => {
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
    let list: unknown;
    try {
      list = JSON.parse(text);
    } catch {
      list = undefined;
    }
    if (typeof list !== 'object' || list === null || Array.isArray(list) || !Object.values(list).every((value) => typeof value === 'string')) {
      throw new Error(`${path} is not a list of trusted workspaces: fix it, or delete it to be asked again`);
    }
    return list as Record<string, string>;
  };

  return {
    has: (workspace, fingerprint) => read()[workspace] === fingerprint,
    add(workspace, fingerprint) {
      const next = { ...read(), [workspace]: fingerprint };
      mkdirSync(dirname(path), { recursive: true });
      const temp = `${path}.tmp`;
      writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      renameSync(temp, path); // a crash leaves the old list or the new one, never half of one
    },
  };
}
