import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { cloneRepository } from '../../core/clone';
import { loadConfig, summarize } from '../../core/config';
import { createRunner } from '../../core/runner';
import type { Runner, WorkspaceSpec } from '../../core/runner-types';
import { ensureRepository, inspectFolder, type Inspection } from '../../core/setup';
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

/**
 * Starts a git repository in a folder that has none. Without a `.cockpit.yml` what it runs is the check the person was
 * just shown, so its fingerprint comes back approved; a config is shown to them first, as everywhere.
 */
export function initialiseWorkspace(workspace: string, runnerFor: (spec: WorkspaceSpec) => Runner = createRunner): Promise<{ fingerprint?: string }> {
  return withRunner(workspace, runnerFor, async (runner, spec) => {
    await ensureRepository(runner, spec.path);
    const config = await loadConfig(runner, spec.path, async () => ({}));
    return config.detected === true ? { fingerprint: summarize(config).fingerprint } : {};
  });
}

/** A folder with a repository for a task that has no project yet, under `parent`, named after the task's first words. */
export async function newProject(parent: string, task: string): Promise<{ workspace: string; fingerprint?: string }> {
  const name = (task.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 4).join('-').slice(0, 40) || 'project';
  await mkdir(parent, { recursive: true });
  for (let n = 1; ; n++) {
    const workspace = join(parent, n === 1 ? name : `${name}-${n}`);
    try {
      await mkdir(workspace);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    return { workspace, ...(await initialiseWorkspace(workspace)) };
  }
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
