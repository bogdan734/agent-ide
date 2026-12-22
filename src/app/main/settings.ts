import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Language } from '../shared/text';

/** The app's own switches, kept in the app's folder and never read from a repository, so a cloned one cannot turn a switch on. */
export type Settings = { bypass: boolean; autoApply: boolean; language: Language };

export interface SettingsStore {
  get(): Settings;
  /** Changes what `patch` names and gives the result; rejects an unknown name and a value of another kind. */
  set(patch: Partial<Settings>): Settings;
}

const DEFAULTS: Settings = { bypass: false, autoApply: false, language: 'system' };
const LANGUAGES: Language[] = ['system', 'en', 'ru'];

function checked(patch: unknown, from: string): Partial<Settings> {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) throw new Error(`${from} is not a set of settings`);
  for (const [name, value] of Object.entries(patch)) {
    if (!Object.hasOwn(DEFAULTS, name)) throw new Error(`${from} has an unknown setting: ${name}`);
    if (typeof value !== typeof DEFAULTS[name as keyof Settings]) throw new Error(`${from}: ${name} must be a ${typeof DEFAULTS[name as keyof Settings]}`);
    if (name === 'language' && !LANGUAGES.includes(value as Language)) throw new Error(`${from}: ${name} must be one of ${LANGUAGES.join(', ')}`);
  }
  return patch as Partial<Settings>;
}

/** One small JSON file, read on every call. */
export function fileSettings(path: string): SettingsStore {
  const get = (): Settings => {
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULTS };
      throw error;
    }
    let found: unknown;
    try {
      found = JSON.parse(text);
    } catch {
      found = undefined;
    }
    return { ...DEFAULTS, ...checked(found, `${path} (delete it to go back to the defaults)`) };
  };

  return {
    get,
    set(patch) {
      const next = { ...get(), ...checked(patch, 'the change') };
      mkdirSync(dirname(path), { recursive: true });
      const temp = `${path}.tmp`;
      writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      renameSync(temp, path);
      return next;
    },
  };
}
