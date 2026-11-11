import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCockpit, type Cockpit } from '../src/core/cockpit';
import { smokeLane, watchForKeys } from './helpers/agent-smoke';
import { isolateGit, makeRepo, type TempRepo } from './helpers/repo';

// COCKPIT_REAL_AGENTS=1: the real Claude and Gemini ACP adapters on this machine, with your own keys in this
// shell (ANTHROPIC_API_KEY, GEMINI_API_KEY). It bills those keys, so set a spend limit on the Claude key first.
// Not part of scripts/check.
const AGENTS = [
  // Pinned: the adapter receives the API key, so a new version is a deliberate bump, not whatever `npx -y` finds.
  { name: 'claude', key: 'ANTHROPIC_API_KEY', command: 'npx', args: ['-y', '@agentclientprotocol/claude-agent-acp@0.106.0'] },
  { name: 'gemini', key: 'GEMINI_API_KEY', command: 'gemini', args: ['--acp'] }, // builds before the rename take --experimental-acp
];
const PROMPT = 'Create a file named hello.txt that contains the single word hello. Do nothing else.';
const CONFIG = [
  'gate: "true"',
  'agents:',
  ...AGENTS.flatMap((agent) => [`  ${agent.name}:`, `    command: ${JSON.stringify(agent.command)}`, `    args: ${JSON.stringify(agent.args)}`, `    envPass: [${agent.key}]`]),
  '',
].join('\n');

function keysInEnv(): string[] {
  return AGENTS.map((agent) => process.env[agent.key]).filter((value): value is string => value !== undefined && value !== '');
}

describe.skipIf(process.env.COCKPIT_REAL_AGENTS !== '1')('real agents', () => {
  let repo: TempRepo;
  let cockpit: Cockpit;
  let stopWatching: () => Promise<string | undefined>;

  beforeAll(async () => {
    isolateGit();
    repo = makeRepo();
    repo.write('.cockpit.yml', CONFIG);
    repo.commitAll('init');
    cockpit = await createCockpit({ workspace: { kind: 'local', path: repo.dir } });
    stopWatching = watchForKeys(keysInEnv());
  }, 60_000);

  afterAll(async () => {
    await stopWatching?.();
    await cockpit?.close();
    repo?.remove();
    vi.unstubAllEnvs();
  });

  it.each(AGENTS)('the $name agent completes a trivial prompt and creates hello.txt', { timeout: 240_000 }, async ({ name, key }) => {
    expect(process.env[key], `${key} is not set in this shell`).toBeTruthy();
    const result = await smokeLane(cockpit, name, PROMPT);
    // Agents differ in whether they ask first: both outcomes are fine, the run only has to finish.
    process.stderr.write(`[real-agents] ${name}: ${result.permissions} permission request(s), all allowed\n`); // vitest shows stderr only
    expect(result.lane.state, result.lane.error).toBe('review');
    expect(result.hello?.trim().toLowerCase()).toBe('hello');
  });

  it('neither key appears in argv or in the lane log', async () => {
    expect(keysInEnv(), 'no API key is set in this shell, so there is nothing to look for').not.toHaveLength(0);
    expect(await stopWatching()).toBeUndefined();
    const log = JSON.stringify(cockpit.lanes());
    for (const key of keysInEnv()) expect(log.includes(key)).toBe(false);
  });
});
