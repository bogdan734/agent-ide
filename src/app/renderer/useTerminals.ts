import { useEffect, useRef, useState } from 'react';
import type { CockpitApi } from '../shared/ipc';
import { messageOf } from './message';

/** One shell per place: `home` before a workspace is open, `repo`, or `lane:<id>`. */
export type Shell = { key: string; id?: string; exit?: number; problem?: string };

const KEPT = 200_000; // characters of output replayed when a terminal comes back on screen
const FIRST_SIZE = { cols: 100, rows: 24 };

export function useTerminals(api: CockpitApi) {
  const [shells, setShells] = useState<Shell[]>([]);
  const output = useRef(new Map<string, string>());
  const views = useRef(new Map<string, (data: string) => void>());
  const opening = useRef(new Set<string>());
  const queued = useRef(new Map<string, string>()); // by key: what to type once its shell is there

  useEffect(
    () =>
      api.onTerminal((event) => {
        if ('data' in event) {
          output.current.set(event.id, `${output.current.get(event.id) ?? ''}${event.data}`.slice(-KEPT));
          views.current.get(event.id)?.(event.data);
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
        const text = queued.current.get(key);
        queued.current.delete(key);
        if (text !== undefined) void api.writeTerminal(id, text);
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
    /** Puts `text` on the shell's command line, without running it: the person presses Enter. */
    type(key: string, laneId: string | undefined, text: string) {
      const shell = alive(key);
      if (shell?.id !== undefined) void api.writeTerminal(shell.id, text);
      else {
        queued.current.set(key, text);
        open(key, laneId);
      }
    },
    input: (id: string, data: string) => void api.writeTerminal(id, data),
    resize: (id: string, size: { cols: number; rows: number }) => void api.resizeTerminal(id, size),
    /** Writes what the shell printed so far and then what it prints. Returns the way to stop. */
    attach(id: string, write: (data: string) => void): () => void {
      write(output.current.get(id) ?? '');
      views.current.set(id, write);
      return () => void views.current.delete(id);
    },
  };
}
