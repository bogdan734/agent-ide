import { execFileSync } from 'node:child_process';

const MARKER = '\0::env::\0';

/**
 * An app opened from Finder gets a bare environment: node, the agents' CLIs and the keys their blocks name are in the one
 * the person's login shell sets up. Undefined when the shell cannot say, which is logged without what it printed.
 */
export function shellVariables(shell: string): Record<string, string> | undefined {
  try {
    // interactive too: many set variables in the rc file only; the marker skips whatever the rc files print
    const printed = execFileSync(shell, ['-ilc', "printf '\\0::env::\\0'; env -0"], { encoding: 'utf8', timeout: 5000, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    const listed = printed.split(MARKER)[1];
    if (listed === undefined) throw new Error('no environment in what it printed');
    const variables: Record<string, string> = {};
    for (const entry of listed.split('\0')) {
      const at = entry.indexOf('=');
      if (at > 0) variables[entry.slice(0, at)] = entry.slice(at + 1);
    }
    return variables;
  } catch (error) {
    // never the error itself: it holds what the shell printed, keys included
    const { code, status } = error as { code?: string; status?: number };
    console.error(`cannot read the environment of ${shell}: ${code ?? (status === undefined ? 'it printed none' : `exit ${status}`)}`);
    return undefined;
  }
}
