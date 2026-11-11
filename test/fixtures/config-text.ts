import { loadConfig } from '../../src/core/config';
import type { Runner } from '../../src/core/runner';

/** The text of a `.cockpit.yml` goes through the real reader, which is the judge of whether a block is a valid agent. */
export async function loadYaml(yaml: string) {
  const runner = { exec: async () => ({ code: 0, stdout: yaml, stderr: '' }) } as unknown as Runner;
  return loadConfig(runner, '/repo');
}

/** A block of agents as the file that holds them. */
export const inFile = (block: string) => `gate: g\nbase: main\nagents:\n${block}`;
