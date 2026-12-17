import { homedir } from 'node:os';
import { spawn, type IPty } from 'node-pty';
import type { ShellCommand } from './runner-types';

export type TerminalSize = { cols: number; rows: number };
export type TerminalEvent = { id: string; data: string } | { id: string; exit: number };
export type Terminals = {
  open(command: ShellCommand, size: TerminalSize): string;
  write(id: string, data: string): void;
  resize(id: string, size: TerminalSize): void;
  close(id: string): void;
  closeAll(): void;
  onEvent(callback: (event: TerminalEvent) => void): () => void;
};

const fits = (n: number) => Number.isInteger(n) && n > 0 && n <= 1000;

function checked(size: TerminalSize): TerminalSize {
  if (!fits(size.cols) || !fits(size.rows)) throw new Error('a terminal size must be whole columns and rows from 1 to 1000');
  return size;
}

/** The person's own environment, without the variables that only make sense inside Electron. */
function environment(): Record<string, string> {
  const own = Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && !entry[0].startsWith('ELECTRON_'));
  return { ...Object.fromEntries(own), TERM: 'xterm-256color' };
}

/**
 * Shells in pseudo-terminals for the person to type into: their own tools and sign-ins, which the cockpit never sees
 * the inside of. A shell that ended leaves nothing behind, and input still on its way to it is dropped.
 */
export function createTerminals(): Terminals {
  const sessions = new Map<string, IPty>();
  const listeners = new Set<(event: TerminalEvent) => void>();
  const emit = (event: TerminalEvent) => listeners.forEach((listener) => listener(event));
  let count = 0;
  return {
    open(command, size) {
      const { cols, rows } = checked(size);
      const [file, ...args] = command.argv;
      if (file === undefined) throw new Error('a terminal needs a command');
      const id = `t${++count}`;
      const pty = spawn(file, args, { name: 'xterm-256color', cols, rows, cwd: command.cwd ?? homedir(), env: environment() });
      sessions.set(id, pty);
      pty.onData((data) => emit({ id, data }));
      pty.onExit(({ exitCode }) => {
        sessions.delete(id);
        emit({ id, exit: exitCode });
      });
      return id;
    },
    write(id, data) {
      sessions.get(id)?.write(data);
    },
    resize(id, size) {
      const { cols, rows } = checked(size);
      sessions.get(id)?.resize(cols, rows);
    },
    close(id) {
      sessions.get(id)?.kill();
    },
    closeAll() {
      for (const pty of sessions.values()) pty.kill();
    },
    onEvent(callback) {
      listeners.add(callback);
      return () => void listeners.delete(callback);
    },
  };
}
