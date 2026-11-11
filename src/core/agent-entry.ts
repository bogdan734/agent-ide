import { stringify } from 'yaml';
import type { Price, Tier } from './agent-session';

/** Safe in a lane id and a branch name, and plain YAML as a key. */
export const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

export type EntrySpec = {
  command: string;
  args: string[];
  tier?: Tier;
  family?: string;
  worktree?: boolean;
  price?: Price;
  env?: Record<string, string>;
  envPass?: string[];
};

/**
 * One entry of the `agents:` list of `.cockpit.yml`, indented to be pasted under it. The yaml library does the quoting,
 * so a value with a newline, ": " or "#" in it still reads back as one string and cannot add a key of its own.
 */
export function agentEntry(name: string, spec: EntrySpec): string {
  if (!AGENT_NAME.test(name)) throw new Error('agent name must be letters, digits, "-", "_" or ".", and start with a letter or a digit');
  const { command, args, tier, family, worktree, price, env, envPass } = spec;
  const entry = { command, args, tier, family, worktree, price, env: env !== undefined && Object.keys(env).length > 0 ? env : undefined, envPass };
  return stringify({ [name]: entry }, { lineWidth: 0 }).replace(/^(?=.)/gm, '  ');
}
