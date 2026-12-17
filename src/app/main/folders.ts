import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { cloneRepository } from '../../core/clone';
import { loadConfig, summarize } from '../../core/config';
import { createRunner } from '../../core/runner';
import type { Runner, WorkspaceSpec } from '../../core/runner-types';
import { inspectFolder, writeSetup, type Inspection } from '../../core/setup';
import { sshHostNames } from '../../core/ssh-config';
import { parseWorkspace } from '../../core/workspace';

/** A folder as the page asks about it: `workspace` is what to open, the top of its repository. */
export type FolderView = Inspection & { workspace: string };

async function withRunner<T>(workspace: string, runnerFor: (spec: WorkspaceSpec) => Runner, use: (runner: Runner, spec: WorkspaceSpec) => Promise<T>): Promise<T> {
  const spec = parseWorkspace(workspace);
  const runner = runnerFor(spec);
  try {
    return await use(runner, spec);
  } finally {
    await runner.close();
  }
}

export function inspectWorkspace(workspace: string, runnerFor: (spec: WorkspaceSpec) => Runner = createRunner): Promise<FolderView> {
  return withRunner(workspace, runnerFor, async (runner, spec) => {
    const found = await inspectFolder(runner, spec.path);
    const top = spec.kind === 'local' ? found.root : workspace.replace(/^(ssh:\/\/[^/]+).*$/, `$1${encodeURI(found.root)}`);
    return { ...found, workspace: top };
  });
}

/** Writes and commits the config, and gives its fingerprint: the person has just seen what it holds. */
export function setUpWorkspace(workspace: string, config: string, runnerFor: (spec: WorkspaceSpec) => Runner = createRunner): Promise<{ fingerprint: string }> {
  return withRunner(workspace, runnerFor, async (runner, spec) => {
    await writeSetup(runner, spec.path, config);
    return { fingerprint: summarize(await loadConfig(runner, spec.path)).fingerprint };
  });
}

export function cloneInto(url: string, parent: string): Promise<string> {
  return withRunner(parent, createRunner, (runner) => cloneRepository(runner, url, parent));
}

export async function sshHosts(file: string = join(homedir(), '.ssh', 'config')): Promise<string[]> {
  try {
    return sshHostNames(await readFile(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
