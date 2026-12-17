import { useEffect, useRef, useState } from 'react';
import type { CockpitApi } from '../shared/ipc';
import { messageOf } from './message';

/** One shell per place: `home` before a workspace is open, `repo`, or `lane:<id>`. */
export type Shell = { key: string; id?: string; exit?: number; problem?: string };
/** A terminal on screen, as the shell's owner sees it. */
export type TerminalScreen = { write(data: string): void; focus(): void };

const KEPT = 200_000; // characters of output replayed when a terminal comes back on screen
const FIRST_SIZE = { cols: 100, rows: 24 };

export function useTerminals(api: CockpitApi) {
  const [shells, setShells] = useState<Shell[]>([]);
  const output = useRef(new Map<string, string>());
  const views = useRef(new Map<string, TerminalScreen>());
  const opening = useRef(new Set<string>());
  const queued = useRef(new Map<string, string>()); // by key: what to type once its shell is there
  const waiting = useRef(new Map<string, string>()); // by id: typed once the shell has printed something, such as its prompt

  const flush = (id: string) => {
    const line = waiting.current.get(id);
    if (line === undefined || !output.current.has(id)) return;
    waiting.current.delete(id);
    void api.writeTerminal(id, line);
  };

  useEffect(
    () =>
      api.onTerminal((event) => {
        if ('data' in event) {
          output.current.set(event.id, `${output.current.get(event.id) ?? ''}${event.data}`.slice(-KEPT));
          views.current.get(event.id)?.write(event.data);
          flush(event.id);
        } else {
          setShells((all) => all.map((shell) => (shell.id === event.id ? { ...shell, exit: event.exit } : shell)));
        }
      }),
    [api],
  );

  const alive = (key: string) => shells.find((shell) => shell.key === key && shell.exit === undefined && shell.problem === undefined);

  /** Opens the shell of a place unless it has one that still runs. */
  const open = (key: string, laneId: string | undefined) => {
    if (alive(key) !== undefined || opening.current.has(key)) return;
    opening.current.add(key);
    setShells((all) => [...all.filter((shell) => shell.key !== key), { key }]);
    api.openTerminal(laneId, FIRST_SIZE).then(
      (id) => {
        opening.current.delete(key);
        setShells((all) => all.map((shell) => (shell.key === key ? { ...shell, id } : shell)));
        const line = queued.current.get(key);
        queued.current.delete(key);
        if (line === undefined) return;
        waiting.current.set(id, line);
        flush(id);
      },
      (error: unknown) => {
        opening.current.delete(key);
        setShells((all) => all.map((shell) => (shell.key === key ? { ...shell, problem: messageOf(error) } : shell)));
      },
    );
  };

  return {
    shells,
    open,
    /** Puts `text` on the shell's command line in place of what is there, without running it: the person presses Enter. */
    type(key: string, laneId: string | undefined, text: string) {
      const line = `\x15${text}`; // Ctrl+U clears the line first, so two picks do not run together
      const shell = alive(key);
      if (shell?.id === undefined) {
        queued.current.set(key, line);
        open(key, laneId);
        return;
      }
      void api.writeTerminal(shell.id, line);
      views.current.get(shell.id)?.focus();
    },
    input: (id: string, data: string) => void api.writeTerminal(id, data),
    resize: (id: string, size: { cols: number; rows: number }) => void api.resizeTerminal(id, size),
    /** Writes what the shell printed so far and then what it prints. Returns the way to stop. */
    attach(id: string, screen: TerminalScreen): () => void {
      screen.write(output.current.get(id) ?? '');
      views.current.set(id, screen);
      return () => void views.current.delete(id);
    },
  };
}
