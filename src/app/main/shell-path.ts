import { execFileSync } from 'node:child_process';

/**
 * An app opened from Finder gets a bare PATH: node, the agents and their CLIs are on the one the person's login shell
 * sets up. Undefined when the shell cannot say, which is logged.
 */
export function shellPath(shell: string): string | undefined {
  try {
    // interactive too: many set PATH in the rc file only; the marker skips whatever the rc files print
    const printed = execFileSync(shell, ['-ilc', 'echo "::$PATH"'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    return printed.split('\n').filter((line) => line.startsWith('::')).pop()?.slice(2) || undefined;
  } catch (error) {
    console.error(`cannot read PATH from ${shell}:`, error);
    return undefined;
  }
}
