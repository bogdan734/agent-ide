import type { Readable, Writable } from 'node:stream';

export type LocalWorkspace = { kind: 'local'; path: string };
export type SshWorkspace = { kind: 'ssh'; host: string; user?: string; port?: number; path: string };
export type WorkspaceSpec = LocalWorkspace | SshWorkspace;

export type ExecResult = { code: number; stdout: string; stderr: string };
export type ExecOpts = { cwd?: string; env?: Record<string, string>; timeoutMs?: number };
export type SpawnOpts = {
  cwd?: string;
  env?: Record<string, string>;
  /** Reaches the process environment only: never argv, never a log. */
  secretEnv?: Record<string, string>;
};
export type ExitInfo = { code: number | null; signal: NodeJS.Signals | null };
/** What to run here, in a terminal, to get the person's login shell in a folder of the workspace. */
export type ShellCommand = { argv: string[]; cwd?: string };

/** Callers of `spawn` must read stdout and stderr, or the pipes fill and the process stalls. */
export interface StdioProcess {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  exit: Promise<ExitInfo>;
  /** Signals the process and its children; `exit` says when it is gone. Rejects when the signal cannot be delivered. */
  kill(signal?: NodeJS.Signals): Promise<void>;
}

/**
 * `exec` and `spawn` reject when the command cannot start (missing binary, bad cwd, ssh failure) and
 * resolve once it ran, whatever its exit code.
 */
export interface Runner {
  readonly kind: 'local' | 'ssh';
  exec(cmd: string[], o?: ExecOpts): Promise<ExecResult>;
  spawn(cmd: string[], o?: SpawnOpts): Promise<StdioProcess>;
  shell(cwd: string): ShellCommand;
  /** Stops everything this runner started. */
  close(): Promise<void>;
}
