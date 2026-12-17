import { LocalRunner } from './runner-local';
import { SshRunner } from './runner-ssh';
import type { Runner, WorkspaceSpec } from './runner-types';

export type {
  ExecOpts,
  ExecResult,
  ExitInfo,
  LocalWorkspace,
  Runner,
  ShellCommand,
  SpawnOpts,
  SshWorkspace,
  StdioProcess,
  WorkspaceSpec,
} from './runner-types';
export { shQuote } from './shell';
export { parseWorkspace } from './workspace';

/** The one place that knows whether a workspace is local or behind ssh. */
export function createRunner(ws: WorkspaceSpec, o: { sshBin?: string; sshOptions?: string[] } = {}): Runner {
  return ws.kind === 'local' ? new LocalRunner(ws) : new SshRunner(ws, o.sshBin ?? 'ssh', o.sshOptions ?? []);
}
