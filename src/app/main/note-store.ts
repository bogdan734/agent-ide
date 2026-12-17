import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Note, NoteStore } from '../../core/notes';

/** The person's notes, per workspace, in the app's own data folder: never in the repository. */
export function fileNotes(path: string): (workspace: string) => NoteStore & { add(note: Omit<Note, 'id'>): void } {
  const read = (): Record<string, Note[]> => {
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as Record<string, Note[]>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw new Error(`${path} cannot be read: ${(error as Error).message}`);
    }
  };
  const write = (all: Record<string, Note[]>) => {
    mkdirSync(dirname(path), { recursive: true });
    const temp = `${path}.tmp`;
    writeFileSync(temp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, path);
  };
  return (workspace) => ({
    list: () => read()[workspace] ?? [],
    add(note) {
      const all = read();
      write({ ...all, [workspace]: [...(all[workspace] ?? []), { ...note, id: randomUUID() }] });
    },
    remove(id) {
      const all = read();
      write({ ...all, [workspace]: (all[workspace] ?? []).filter((note) => note.id !== id) });
    },
  });
}
