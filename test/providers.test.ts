import { describe, expect, it } from 'vitest';
import { assignRoles } from '../src/core/roles';
import { accountSignIn, agentBlock, CLAUDE_ADAPTER, customEndpoint, MANUS_NOTES, manusBlock, RECIPES, SIGNED_IN, signedInBlock, type Recipe, type SignedIn } from '../src/core/providers';
import { inFile, loadYaml as load } from './fixtures/config-text';

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected a refusal, got a result');
}

const SLOTS = [
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL',
];
const keyed = RECIPES.filter((recipe): recipe is Recipe & { keyVar: string } => recipe.keyVar !== undefined);

describe('the recipes', () => {
  it('name MiniMax, Kimi, GLM, a local Ollama and OpenRouter, each once, with the page it was read from and the day it was read', () => {
    expect(RECIPES.map((recipe) => recipe.id)).toEqual(['minimax', 'kimi', 'glm', 'ollama', 'openrouter']);
    for (const recipe of RECIPES) {
      expect(recipe.label, recipe.id).not.toBe('');
      expect(recipe.docs, recipe.id).toMatch(/^https:\/\//);
      expect(recipe.checked, recipe.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(recipe.notes.length, recipe.id).toBeGreaterThan(0);
    }
  });

  it.each(RECIPES)('$id renders a block that the config reader takes as an agent, with every model slot set', async (recipe) => {
    const agent = (await load(inFile(agentBlock(recipe)))).agents[recipe.id];
    expect(agent).toMatchObject({ command: 'npx', args: ['-y', CLAUDE_ADAPTER], tier: recipe.tier, family: recipe.family });
    expect(agent?.env).toMatchObject({ ANTHROPIC_BASE_URL: recipe.baseUrl });
    for (const slot of SLOTS) expect(agent?.env?.[slot], slot).toBe(recipe.model);
  });

  it.each(keyed)('$id takes its key from $keyVar in the shell and never holds a key in the file', async (recipe) => {
    const agent = (await load(inFile(agentBlock(recipe)))).agents[recipe.id];
    expect(agent?.envPass).toEqual([`ANTHROPIC_AUTH_TOKEN=$${recipe.keyVar}`]);
    expect(agent?.env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN');
    expect(agent?.env?.ANTHROPIC_API_KEY ?? '').toBe(''); // no key in the file; OpenRouter asks for it to be set empty
  });

  it('the local recipe needs no key: a placeholder token in env, tier local, nothing passed from the shell, no price', async () => {
    const agent = (await load(inFile(agentBlock(RECIPES.find((recipe) => recipe.id === 'ollama') as Recipe)))).agents.ollama;
    expect(agent).toMatchObject({ tier: 'local', env: { ANTHROPIC_AUTH_TOKEN: 'ollama', ANTHROPIC_BASE_URL: 'http://localhost:11434' } });
    expect(agent).not.toHaveProperty('envPass');
    expect(agent).not.toHaveProperty('price');
  });

  it('carry a price only where one was read from the vendor page; the others leave it for the person', async () => {
    const priced = await Promise.all(RECIPES.map(async (recipe) => [recipe.id, (await load(inFile(agentBlock(recipe)))).agents[recipe.id]?.price] as const));
    expect(Object.fromEntries(priced)).toEqual({
      minimax: { input: 0.15, output: 0.6, cached: 0.015 },
      kimi: undefined,
      glm: { input: 0.15, output: 0.5, cached: 0.03 },
      ollama: undefined,
      openrouter: { input: 0, output: 0, cached: 0 }, // the free models
    });
  });

  it("carry each vendor's own context settings as plain env, quoted so they stay strings", async () => {
    const agents = (await load(inFile(RECIPES.map((recipe) => agentBlock(recipe)).join('')))).agents;
    expect(agents.minimax?.env).toMatchObject({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '524288' });
    expect(agents.kimi?.env).toMatchObject({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000' });
    expect(agents.glm?.env).toMatchObject({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000', API_TIMEOUT_MS: '3000000' });
  });

  it('the MiniMax block reads like this, ready to paste under agents:', () => {
    expect(agentBlock(RECIPES[0] as Recipe)).toBe(`  minimax:
    command: npx
    args:
      - -y
      - "@agentclientprotocol/claude-agent-acp@0.106.0"
    tier: fast
    family: minimax
    price:
      input: 0.15
      output: 0.6
      cached: 0.015
    env:
      ANTHROPIC_BASE_URL: https://api.minimax.io/anthropic
      ANTHROPIC_MODEL: MiniMax-M3.1-Flash[1m]
      ANTHROPIC_DEFAULT_OPUS_MODEL: MiniMax-M3.1-Flash[1m]
      ANTHROPIC_DEFAULT_SONNET_MODEL: MiniMax-M3.1-Flash[1m]
      ANTHROPIC_DEFAULT_FABLE_MODEL: MiniMax-M3.1-Flash[1m]
      ANTHROPIC_DEFAULT_HAIKU_MODEL: MiniMax-M3.1-Flash[1m]
      CLAUDE_CODE_SUBAGENT_MODEL: MiniMax-M3.1-Flash[1m]
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: "524288"
    envPass:
      - ANTHROPIC_AUTH_TOKEN=$MINIMAX_API_KEY
`);
  });
});

describe('agentBlock', () => {
  const minimax = RECIPES[0] as Recipe;

  it('takes another agent name, model and address for the same recipe', async () => {
    const block = agentBlock(minimax, { name: 'cheap', model: 'MiniMax-M3', baseUrl: 'https://api.minimaxi.com/anthropic' });
    const agent = (await load(inFile(block))).agents.cheap;
    expect(agent?.env).toMatchObject({
      ANTHROPIC_BASE_URL: 'https://api.minimaxi.com/anthropic',
      ANTHROPIC_MODEL: 'MiniMax-M3',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'MiniMax-M3',
    });
  });

  it.each(['', 'has space', 'a:b', 'two\nlines', '#x'])('refuses the agent name %j', (name) => {
    expect(() => agentBlock(minimax, { name })).toThrow(/agent name/);
  });

  it.each([
    ['an address that is not a URL', { baseUrl: 'minimax' }, /address/],
    ['a blank model name', { model: ' ' }, /model/],
  ])('refuses %s in the options too', (_what, options, message) => {
    expect(() => agentBlock(minimax, options)).toThrow(message);
  });
});

describe('customEndpoint', () => {
  it('makes an endpoint for any Anthropic-compatible server; its block loads, with no price and no family of its own', async () => {
    const endpoint = customEndpoint('https://api.deepseek.com/anthropic', 'deepseek-chat', 'DEEPSEEK_API_KEY');
    const agent = (await load(inFile(agentBlock(endpoint, { name: 'deepseek' })))).agents.deepseek;
    expect(agent?.envPass).toEqual(['ANTHROPIC_AUTH_TOKEN=$DEEPSEEK_API_KEY']);
    expect(agent?.env).toMatchObject({ ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_MODEL: 'deepseek-chat' });
    expect(agent).not.toHaveProperty('price');
    expect(agent).not.toHaveProperty('family');
  });

  it.each([
    ['an address that is not a URL', 'api.example.com', 'm', 'K', /address/],
    ['an address that is not http or https', 'ftp://api.example.com', 'm', 'K', /address/],
    ['an address with a user and password in it', 'https://me:pw@api.example.com', 'm', 'K', /address/],
    ['an address with a query in it', 'https://api.example.com/v1?key=abc', 'm', 'K', /address/],
    ['a model name over two lines', 'https://a.example.com', 'm\nn', 'K', /model/],
    ['a blank model name', 'https://a.example.com', ' ', 'K', /model/],
    ['a key variable that is not a variable name', 'https://a.example.com', 'm', 'sk-abc-123', /key variable/],
  ])('refuses %s', (_what, baseUrl, model, keyVar, message) => {
    expect(() => customEndpoint(baseUrl, model, keyVar)).toThrow(message);
  });

  it.each([
    ['key variable', 'https://a.example.com', 'm', 'sk-live-abc-123', 'sk-live-abc-123'],
    ['address', 'https://me:hunter2@a.example.com', 'm', 'K', 'hunter2'],
    ['address', 'https://a.example.com/?key=hunter2', 'm', 'K', 'hunter2'],
  ])('never repeats a refused %s: it may be a key pasted by mistake', (_what, baseUrl, model, keyVar, secret) => {
    expect(refusal(() => customEndpoint(baseUrl, model, keyVar))).not.toContain(secret);
  });
});

describe('manusBlock', () => {
  const BRIDGE = '/opt/agent-ide/out/manus-acp/main.mjs';

  it('is an agent that node starts from the bridge file, with its key taken from the shell, that does not work in the worktree', async () => {
    const agent = (await load(inFile(manusBlock({ bridge: BRIDGE })))).agents.manus;
    expect(agent).toMatchObject({ command: 'node', args: [BRIDGE], tier: 'strong', family: 'manus', worktree: false, envPass: ['MANUS_API_KEY'] });
    expect(agent).not.toHaveProperty('env'); // no profile was asked for
    expect(agent).not.toHaveProperty('price'); // Manus counts credits, not tokens
  });

  it('reads like this, ready to paste under agents:', () => {
    expect(manusBlock({ bridge: BRIDGE })).toBe(`  manus:
    command: node
    args:
      - /opt/agent-ide/out/manus-acp/main.mjs
    tier: strong
    family: manus
    worktree: false
    envPass:
      - MANUS_API_KEY
`);
  });

  it('takes another agent name, and a profile that goes to env, which is plain and not secret', async () => {
    const agent = (await load(inFile(manusBlock({ bridge: BRIDGE, name: 'research', profile: 'max' })))).agents.research;
    expect(agent?.env).toEqual({ MANUS_AGENT_PROFILE: 'max' });
    expect(agent?.envPass).toEqual(['MANUS_API_KEY']);
  });

  it('a blank profile asks for none', async () => {
    expect((await load(inFile(manusBlock({ bridge: BRIDGE, profile: '' })))).agents.manus).not.toHaveProperty('env');
  });

  it.each([
    ['a bridge that is blank', { bridge: ' ' }, /bridge/],
    ['a bridge that is not an absolute path', { bridge: 'out/manus-acp/main.mjs' }, /bridge/],
    ['a bridge over two lines', { bridge: '/a\n/b' }, /bridge/],
    ['a profile Manus does not know', { bridge: BRIDGE, profile: 'fast' }, /MANUS_AGENT_PROFILE/],
    ['an agent name with a space in it', { bridge: BRIDGE, name: 'has space' }, /agent name/],
  ])('refuses %s', (_what, options, message) => {
    expect(() => manusBlock(options)).toThrow(message);
  });

  it.each([
    ['bridge', { bridge: 'sk-live-abc-123' }, 'sk-live-abc-123'],
    ['profile', { bridge: BRIDGE, profile: 'sk-live-abc-123' }, 'sk-live-abc-123'],
  ])('never repeats a refused %s: it may be a key pasted by mistake', (_what, options, secret) => {
    expect(refusal(() => manusBlock(options))).not.toContain(secret);
  });

  it('comes with notes that say what Manus is sent and what it does not see, and where its files go', () => {
    const notes = MANUS_NOTES.join('\n');
    expect(notes).toMatch(/only the text of the prompt/);
    expect(notes).toMatch(/diffs of the changes/);
    expect(notes).toMatch(/manus-output\//);
  });
});

const signedIn = (id: string): SignedIn => SIGNED_IN.find((agent) => agent.id === id) as SignedIn;
const BRIDGE = '/opt/agent-ide/out/claude-cli-acp/main.mjs';
const entry = async (agent: SignedIn, o: { account?: string } = {}) => (await load(inFile(signedInBlock(agent, { ...o, bridge: BRIDGE })))).agents[agent.id];

describe('the agents that use a sign-in of their own', () => {
  it('are Claude Code, Codex, Copilot, Antigravity and OpenCode, with a block that takes no key', async () => {
    expect(SIGNED_IN.map((agent) => agent.id)).toEqual(['claude', 'codex', 'copilot', 'antigravity', 'opencode']);
    for (const agent of SIGNED_IN) {
      expect(await entry(agent), agent.id).not.toHaveProperty('envPass');
      expect(agent.docs, agent.id).toMatch(/^https:\/\//);
      expect(agent.notes.length, agent.id).toBeGreaterThan(0);
    }
  });

  it('run Claude Code through the bridge, and keep a key in the shell from taking over the plan', async () => {
    expect(await entry(signedIn('claude'))).toMatchObject({ command: 'node', args: [BRIDGE], env: { ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '' } });
    expect(() => signedInBlock(signedIn('claude'), { bridge: 'out/main.mjs' })).toThrow('bridge must be the full path');
  });

  it('start Codex and OpenCode asking before every change', async () => {
    expect((await entry(signedIn('codex')))?.env).toEqual({ INITIAL_AGENT_MODE: 'read-only', CODEX_CONFIG: '{"model_reasoning_effort":"high"}' });

    const env = (await entry(signedIn('opencode')))?.env as Record<string, string>;
    expect(env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe('1'); // the repository cannot allow what the person has not
    const rules = (JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '') as { permissions: { action: string; resource: string; effect: string }[] }).permissions;
    expect(rules[0]).toEqual({ action: '*', resource: '*', effect: 'ask' });
    expect(rules.filter((rule) => rule.effect === 'allow').map((rule) => rule.action)).toEqual(['read', 'glob', 'grep']);
  });

  it('give Claude and Codex a cheap and a strong entry, so Auto has something to switch between', async () => {
    for (const id of ['claude', 'codex']) {
      const { agents } = await load(inFile(signedInBlock(signedIn(id), { bridge: BRIDGE })));
      const fast = agents[`${id}-fast`] as NonNullable<(typeof agents)[string]>;
      expect([fast.tier, agents[id]?.tier], id).toEqual(['fast', 'strong']);
      expect(fast.env, id).not.toEqual(agents[id]?.env);
      const specs = Object.values(agents); // in file order, as the cockpit reads them
      expect(assignRoles(specs, { preset: 'quick', prompt: 'fix a typo' }).roles.writer, id).toBe(`${id}-fast`);
      expect(assignRoles(specs, { preset: 'quick', prompt: 'refactor the runner' }).roles.writer, id).toBe(id);
    }
    const { agents } = await load(inFile(signedInBlock(signedIn('claude'), { bridge: BRIDGE })));
    expect(agents['claude-fast']?.env).toMatchObject({ ANTHROPIC_MODEL: 'sonnet', CLAUDE_CODE_EFFORT_LEVEL: 'medium' });
    expect(agents.claude?.env).toMatchObject({ ANTHROPIC_MODEL: 'opus', CLAUDE_CODE_EFFORT_LEVEL: 'high' });
  });

  it('give a second account of Claude or Codex its own folder, and say how to sign it in', async () => {
    expect((await entry(signedIn('claude'), { account: '/home/u/.claude-work' }))?.env).toMatchObject({ CLAUDE_CONFIG_DIR: '/home/u/.claude-work' });
    expect((await entry(signedIn('codex'), { account: '/home/u/my codex' }))?.env).toMatchObject({ CODEX_HOME: '/home/u/my codex' });
    expect(accountSignIn(signedIn('codex'), '/home/u/my codex')).toBe("mkdir -p '/home/u/my codex' && CODEX_HOME='/home/u/my codex' npx -y @openai/codex login");
    expect(accountSignIn(signedIn('claude'), '/home/u/.claude-work')).toBe("mkdir -p '/home/u/.claude-work' && CLAUDE_CONFIG_DIR='/home/u/.claude-work' claude");
    expect(() => signedInBlock(signedIn('codex'), { account: '~/work' })).toThrow('account folder must be the full path');
    expect(accountSignIn(signedIn('copilot'), '/x')).toBeUndefined();
  });
});
