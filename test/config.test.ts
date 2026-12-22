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

  it('an agent can set plain environment variables (env), apart from the secrets it is handed (envPass)', async () => {
    const config = await load(`
gate: g
agents:
  local:
    command: claude-agent-acp
    env:
      ANTHROPIC_BASE_URL: http://localhost:11434
      ANTHROPIC_MODEL: "qwen2.5:14b"
    envPass: [ANTHROPIC_API_KEY]
`);
    expect(config.agents.local).toEqual({
      id: 'local',
      command: 'claude-agent-acp',
      args: [],
      env: { ANTHROPIC_BASE_URL: 'http://localhost:11434', ANTHROPIC_MODEL: 'qwen2.5:14b' },
      envPass: ['ANTHROPIC_API_KEY'],
    });
  });

  it('envPass can hand an agent a shell variable under another name, written NAME=$SHELL_VARIABLE', async () => {
    const config = await load('gate: g\nagents:\n  glm:\n    command: claude-agent-acp\n    envPass: ["ANTHROPIC_AUTH_TOKEN=$ZAI_API_KEY", OTHER]\n');
    expect(config.agents.glm?.envPass).toEqual(['ANTHROPIC_AUTH_TOKEN=$ZAI_API_KEY', 'OTHER']);
    expect(summarize(config).agents[0]?.envPass).toEqual(['ANTHROPIC_AUTH_TOKEN=$ZAI_API_KEY', 'OTHER']);
  });

  it('an error about envPass never repeats what was written after the =, which may be a secret', async () => {
    const error = await load('gate: g\nagents:\n  c:\n    command: x\n    envPass: ["A=sk-live-123"]\n').then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain('sk-live-123');
  });

  it('tier and family say which role an agent suits; they are not set unless written', async () => {
    const config = await load('gate: g\nagents:\n  a:\n    command: x\n    tier: strong\n    family: gemini\n  b:\n    command: y\n');
    expect(config.agents.a).toMatchObject({ tier: 'strong', family: 'gemini' });
    expect(config.agents.b).not.toHaveProperty('tier');
    expect(config.agents.b).not.toHaveProperty('family');
  });

  it('worktree: false marks an agent that only answers; it is not set unless written', async () => {
    const config = await load('gate: g\nagents:\n  a:\n    command: x\n    worktree: false\n  b:\n    command: y\n');
    expect(config.agents.a).toMatchObject({ worktree: false });
    expect(config.agents.b).not.toHaveProperty('worktree');
  });

  it('autoAcceptEdits is off unless it is written true', async () => {
    const withKey = (key: string) => load(`gate: g\n${key}agents:\n  a:\n    command: x\n`);
    expect(await withKey('')).not.toHaveProperty('autoAcceptEdits');
    expect(await withKey('autoAcceptEdits: false\n')).not.toHaveProperty('autoAcceptEdits');
    expect(await withKey('autoAcceptEdits: true\n')).toMatchObject({ autoAcceptEdits: true });
  });

  it('price is US dollars per million tokens: cached defaults to the input price, and nothing is set unless written', async () => {
    const config = await load(
      'gate: g\nagents:\n  a:\n    command: x\n    price: { input: 3, output: 15, cached: 0.3 }\n  b:\n    command: y\n    price: { input: 1.5, output: 6 }\n  c:\n    command: z\n',
    );
    expect(config.agents.a?.price).toEqual({ input: 3, output: 15, cached: 0.3 });
    expect(config.agents.b?.price).toEqual({ input: 1.5, output: 6, cached: 1.5 });
    expect(config.agents.c).not.toHaveProperty('price');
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
    ['envPass that is not a variable name', 'gate: g\nagents:\n  c:\n    command: x\n    envPass: ["A-B"]\n', /envPass: "A-B" is not an environment variable name/],
    ['envPass that gives a value instead of a shell variable', 'gate: g\nagents:\n  c:\n    command: x\n    envPass: ["A=sk-123"]\n', /envPass: "A=…" must be NAME or NAME=\$SHELL_VARIABLE/],
    ['envPass that names no shell variable', 'gate: g\nagents:\n  c:\n    command: x\n    envPass: ["A=$"]\n', /envPass: "A=…" must be NAME or NAME=\$SHELL_VARIABLE/],
    ['envPass that names no agent variable', 'gate: g\nagents:\n  c:\n    command: x\n    envPass: ["=$B"]\n', /envPass: "=…" must be NAME or NAME=\$SHELL_VARIABLE/],
    ['a variable handed over twice', 'gate: g\nagents:\n  c:\n    command: x\n    envPass: [A, "A=$B"]\n', /agent "c": A is passed twice/],
    ['a mapped variable that is also in env', 'gate: g\nagents:\n  c:\n    command: x\n    env:\n      A: x\n    envPass: ["A=$B"]\n', /agent "c": A is in both env and envPass/],
    ['tier that is not one of the three', 'gate: g\nagents:\n  c:\n    command: x\n    tier: great\n', /agent "c" tier must be one of local, fast, strong/],
    ['blank family', 'gate: g\nagents:\n  c:\n    command: x\n    family: " "\n', /agent "c" family must be a non-empty string/],
    ['worktree written as text', 'gate: g\nagents:\n  c:\n    command: x\n    worktree: "false"\n', /agent "c" worktree must be true or false/],
    ['autoAcceptEdits written as text', 'gate: g\nautoAcceptEdits: "yes"\nagents:\n  c:\n    command: x\n', /autoAcceptEdits must be true or false/],
    ['price that is not a mapping', 'gate: g\nagents:\n  c:\n    command: x\n    price: 3\n', /agent "c" price must be a mapping/],
    ['price without an output rate', 'gate: g\nagents:\n  c:\n    command: x\n    price: { input: 3 }\n', /agent "c" price output must be a number/],
    ['price with a negative rate', 'gate: g\nagents:\n  c:\n    command: x\n    price: { input: -1, output: 2 }\n', /agent "c" price input must be a number of dollars per million tokens/],
    ['price with a rate written as text', 'gate: g\nagents:\n  c:\n    command: x\n    price: { input: "3", output: 2 }\n', /agent "c" price input must be a number/],
    ['price with an unknown key', 'gate: g\nagents:\n  c:\n    command: x\n    price: { input: 3, output: 2, cashed: 1 }\n', /unknown key "cashed" in agent "c" price/],
    ['env that is not a mapping','gate: g\nagents:\n  c:\n    command: x\n    env: [A=B]\n', /agent "c" env must be a mapping/],
    ['env value that is not a string', 'gate: g\nagents:\n  c:\n    command: x\n    env:\n      PORT: 8080\n', /agent "c" env PORT must be a string \(quote it\)/],
    ['env name that is not a variable name', 'gate: g\nagents:\n  c:\n    command: x\n    env:\n      "A-B": x\n', /agent "c" env: "A-B" is not an environment variable name/],
    ['env value over several lines', 'gate: g\nagents:\n  c:\n    command: x\n    env:\n      A: "one\\ntwo"\n', /agent "c" env A must be one line/],
    ['a variable in both env and envPass', 'gate: g\nagents:\n  c:\n    command: x\n    env:\n      A: x\n    envPass: [A]\n', /agent "c": A is in both env and envPass/],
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

  it('lists the plain environment variables of an agent by name, so a changed endpoint shows before anything runs', async () => {
    const summary = summarize(await load('gate: g\nagents:\n  local:\n    command: x\n    env:\n      ANTHROPIC_MODEL: qwen2.5:14b\n      ANTHROPIC_BASE_URL: http://localhost:11434\n'));
    expect(summary.agents[0]?.env).toEqual([
      { name: 'ANTHROPIC_BASE_URL', value: 'http://localhost:11434' },
      { name: 'ANTHROPIC_MODEL', value: 'qwen2.5:14b' },
    ]);
  });

  it('lists the price of an agent that has one, so a price that was changed shows before a budget leans on it', async () => {
    const summary = summarize(await load('gate: g\nagents:\n  a:\n    command: x\n    price: { input: 3, output: 15 }\n  b:\n    command: y\n'));
    expect(summary.agents[0]?.price).toEqual({ input: 3, output: 15, cached: 3 });
    expect(summary.agents[1]).not.toHaveProperty('price');
  });

  it('the fingerprint follows the price: a run is only as cheap as the price table says', async () => {
    const withPrice = (price: string) => fingerprintOf(`gate: g\nagents:\n  a:\n    command: x\n${price}`);
    const original = await withPrice('    price: { input: 3, output: 15 }\n');
    expect(await withPrice('    price: { output: 15, input: 3, cached: 3 }\n')).toBe(original);
    expect(await withPrice('    price: { input: 3, output: 1 }\n')).not.toBe(original);
    expect(await withPrice('')).not.toBe(original);
  });

  it('the fingerprint ignores tier, family and worktree: they steer the choice of roles, not what runs', async () => {
    const withKeys = (keys: string) => fingerprintOf(`gate: g\nagents:\n  a:\n    command: x\n${keys}`);
    expect(await withKeys('    tier: strong\n    family: claude\n    worktree: false\n')).toBe(await withKeys(''));
  });

  it('the summary and the fingerprint follow autoAcceptEdits, and leave it out while it is off so that an earlier trust stays valid', async () => {
    const summaryOf = async (key: string) => summarize(await load(`gate: g\n${key}agents:\n  a:\n    command: x\n`));
    const off = await summaryOf('');
    const on = await summaryOf('autoAcceptEdits: true\n');
    expect(on.autoAcceptEdits).toBe(true);
    expect(off).not.toHaveProperty('autoAcceptEdits');
    expect(on.fingerprint).not.toBe(off.fingerprint);
    expect((await summaryOf('autoAcceptEdits: false\n')).fingerprint).toBe(off.fingerprint);
  });

  it('the fingerprint follows an agent environment variable, but not the order they are written in', async () => {
    const withEnv = (env: string) => fingerprintOf(`gate: g\nagents:\n  a:\n    command: x\n    env:\n${env}`);
    const original = await withEnv('      A: "1"\n      B: "2"\n');
    expect(await withEnv('      B: "2"\n      A: "1"\n')).toBe(original);
    expect(await withEnv('      A: "1"\n      B: "3"\n')).not.toBe(original);
    expect(await fingerprintOf('gate: g\nagents:\n  a:\n    command: x\n')).not.toBe(original);
  });

  it('the fingerprint follows where a secret comes from: the same name read from another shell variable is another config', async () => {
    const from = (entry: string) => fingerprintOf(`gate: g\nagents:\n  a:\n    command: x\n    envPass: ["${entry}"]\n`);
    expect(await from('TOKEN=$ONE')).not.toBe(await from('TOKEN=$TWO'));
    expect(await from('TOKEN=$ONE')).not.toBe(await from('TOKEN'));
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

describe('a folder without .cockpit.yml', () => {
  const found = async () => ({ claude: { id: 'claude', command: 'node', args: ['bridge.mjs'] } });

  it('gets the agents that are found, the check its files suggest and the current branch as base', async () => {
    repo.write('package.json', '{ "scripts": { "test": "vitest run" } }');
    const config = await loadConfig(runner, repo.dir, found);
    expect(config).toEqual({
      gate: 'npm install --no-audit --no-fund --no-save && npm test',
      base: (await runner.exec(['git', 'branch', '--show-current'], { cwd: repo.dir })).stdout.trim(),
      agents: await found(),
      autoAcceptEdits: true,
      detected: true,
    });
  });

  it('is what the file says as soon as there is one: nothing is looked for then', async () => {
    repo.write('.cockpit.yml', MINIMAL);
    const detect = vi.fn(found);
    expect(Object.keys((await loadConfig(runner, repo.dir, detect)).agents)).toEqual(['claude']);
    expect(detect).not.toHaveBeenCalled();
  });

  it('is trusted by its check alone: a sign-in that adds an agent does not ask again, a config that appears does', async () => {
    const detected = summarize(await loadConfig(runner, repo.dir, found));
    const more = summarize(await loadConfig(runner, repo.dir, async () => ({ ...(await found()), codex: { id: 'codex', command: 'npx', args: [] } })));
    expect(detected).toMatchObject({ detected: true, autoAcceptEdits: true });
    expect(more.fingerprint).toBe(detected.fingerprint);
    repo.write('.cockpit.yml', 'gate: "true"\nautoAcceptEdits: true\nagents:\n  claude:\n    command: node\n    args: [bridge.mjs]\n');
    expect(summarize(await loadConfig(runner, repo.dir, found)).fingerprint).not.toBe(detected.fingerprint);
  });
});
