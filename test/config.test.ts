import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, summarize } from '../src/core/config';
import { createRunner, type Runner } from '../src/core/runner';
import { isolateGit, makeRepo, type TempRepo } from './helpers/repo';

let repo: TempRepo;
let runner: Runner;

beforeEach(() => {
  isolateGit();
  repo = makeRepo();
  repo.write('a.txt', 'one\n');
  repo.commitAll('init');
  runner = createRunner({ kind: 'local', path: repo.dir });
});

afterEach(async () => {
  await runner.close();
  repo.remove();
  vi.unstubAllEnvs();
});

const load = (yaml: string) => {
  repo.write('.cockpit.yml', yaml);
  return loadConfig(runner, repo.dir);
};

const MINIMAL = 'gate: npm test\nagents:\n  claude:\n    command: claude-agent-acp\n';

describe('loadConfig', () => {
  it('reads the gate, the base and the agents; each agent id is its key', async () => {
    const config = await load(`
gate: scripts/check
base: develop
agents:
  claude:
    command: claude-agent-acp
    envPass: [ANTHROPIC_API_KEY]
  gemini:
    command: gemini
    args: [--experimental-acp]
`);
    expect(config).toEqual({
      gate: 'scripts/check',
      base: 'develop',
      agents: {
        claude: { id: 'claude', command: 'claude-agent-acp', args: [], envPass: ['ANTHROPIC_API_KEY'] },
        gemini: { id: 'gemini', command: 'gemini', args: ['--experimental-acp'] },
      },
    });
  });

  it('base defaults to the current branch', async () => {
    expect((await load(MINIMAL)).base).toBe('main');
    repo.git(['checkout', '-q', '-b', 'trunk']);
    expect((await load(MINIMAL)).base).toBe('trunk');
    expect((await load(`base: release\n${MINIMAL}`)).base).toBe('release');
  });

  it('base must be named when HEAD is detached', async () => {
    repo.git(['checkout', '-q', '--detach']);
    await expect(load(MINIMAL)).rejects.toThrow(/detached/);
    expect((await load(`base: main\n${MINIMAL}`)).base).toBe('main');
  });

  it.each([
    ['missing gate', 'agents:\n  c:\n    command: x\n', /gate/],
    ['blank gate', 'gate: "  "\nagents:\n  c:\n    command: x\n', /gate/],
    ['unknown top-level key', `${MINIMAL}gates: [a]\n`, /unknown key "gates"/],
    ['unknown agent key', 'gate: g\nagents:\n  c:\n    command: x\n    model: y\n', /unknown key "model" in agent "c"/],
    ['missing agents', 'gate: g\n', /agents/],
    ['no agent at all', 'gate: g\nagents: {}\n', /at least one agent/],
    ['agent without command', 'gate: g\nagents:\n  c:\n    args: [a]\n', /agent "c" command/],
    ['args that are not strings', 'gate: g\nagents:\n  c:\n    command: x\n    args: [--port, 8080]\n', /agent "c" args/],
    ['envPass that is not a variable name', 'gate: g\nagents:\n  c:\n    command: x\n    envPass: ["A=B"]\n', /envPass: "A=B"/],
    ['a list instead of a mapping', '- gate\n', /mapping/],
    ['duplicate keys', 'gate: a\ngate: b\nagents:\n  c:\n    command: x\n', /\.cockpit\.yml/],
    ['broken yaml', 'gate: [\n', /\.cockpit\.yml/],
  ])('%s is rejected', async (_name, yaml, message) => {
    await expect(load(yaml)).rejects.toThrow(message);
  });

  it('a missing file is an error that names it', async () => {
    await expect(loadConfig(runner, repo.dir)).rejects.toThrow(/cannot read .*\.cockpit\.yml/);
  });
});

describe('summarize', () => {
  const fingerprintOf = async (yaml: string) => summarize(await load(yaml)).fingerprint;

  it('lists the gate, the base and each agent with the names of the secrets it is handed', async () => {
    const summary = summarize(
      await load(`
gate: scripts/check
agents:
  claude:
    command: npx
    args: [-y, "@agentclientprotocol/claude-agent-acp@0.106.0"]
    envPass: [ANTHROPIC_API_KEY]
  gemini:
    command: gemini
    args: [--acp]
`),
    );
    expect(summary).toMatchObject({
      gate: 'scripts/check',
      base: 'main',
      agents: [
        { name: 'claude', command: 'npx', args: ['-y', '@agentclientprotocol/claude-agent-acp@0.106.0'], envPass: ['ANTHROPIC_API_KEY'] },
        { name: 'gemini', command: 'gemini', args: ['--acp'], envPass: [] },
      ],
    });
    expect(summary.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('the fingerprint ignores layout, comments, agent order and the base, and follows everything that would run', async () => {
    const original = await fingerprintOf('gate: npm test\nagents:\n  a:\n    command: x\n    args: [one]\n  b:\n    command: y\n');
    const reordered = '# a comment\nbase: release\nagents:\n  b: { command: y }\n  a: { command: x, args: [one] }\ngate: npm test\n';
    expect(await fingerprintOf(reordered)).toBe(original);

    for (const changed of [
      'gate: npm run test\nagents:\n  a:\n    command: x\n    args: [one]\n  b:\n    command: y\n',
      'gate: npm test\nagents:\n  a:\n    command: z\n    args: [one]\n  b:\n    command: y\n',
      'gate: npm test\nagents:\n  a:\n    command: x\n    args: [two]\n  b:\n    command: y\n',
      'gate: npm test\nagents:\n  a:\n    command: x\n    args: [one]\n    envPass: [TOKEN]\n  b:\n    command: y\n',
      'gate: npm test\nagents:\n  c:\n    command: x\n    args: [one]\n  b:\n    command: y\n', // an agent under another name
    ]) {
      expect(await fingerprintOf(changed)).not.toBe(original);
    }
  });
});
