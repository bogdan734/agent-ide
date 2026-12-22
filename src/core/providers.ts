import { agentEntry } from './agent-entry';
import type { AgentSpec, Price, Tier } from './agent-session';
import { passedVariable } from './env-pass';
import { profileOf } from './manus-profile';
import { shQuote } from './shell';

/** The adapter that runs Claude Code for every recipe. Pinned because it receives the key; the same pin as in GUIDE.md. */
export const CLAUDE_ADAPTER = '@agentclientprotocol/claude-agent-acp@0.106.0';

/** What it takes to point Claude's adapter at a server that speaks the Anthropic API. */
export type Endpoint = {
  /** The agent's name in the block unless the person picks another. */
  id: string;
  baseUrl: string;
  /** Goes into every model slot: Claude Code asks for a different one per job, and a slot left unset asks the server for a Claude model it does not know. */
  model: string;
  /** The shell variable that holds the key. Absent for a server that needs none. */
  keyVar?: string;
  tier: Tier;
  /** Absent: the agent's name stands in, as in any `.cockpit.yml`. */
  family?: string;
  /** Only a price that was read off the vendor's page. Absent, the cost meter shows tokens and no money. */
  price?: Price;
  /** Plain environment that is not a model slot: a context window, a timeout, a placeholder token. */
  extraEnv?: Record<string, string>;
};

export type Recipe = Endpoint & {
  label: string;
  /** What to know before using it: where the price came from, what the vendor's terms say, what is not confirmed. */
  notes: string[];
  /** The vendor page the values were read from. */
  docs: string;
  /** The day they were read: vendors rename models and move endpoints. */
  checked: string;
};

const SETTINGS_OVERRIDE =
  "MiniMax's and Kimi's guides say an env block in ~/.claude/settings.json overrides variables set outside it. If a lane talks to the wrong server, look there.";

export const RECIPES: readonly Recipe[] = [
  {
    id: 'minimax',
    label: 'MiniMax M3.1 Flash',
    baseUrl: 'https://api.minimax.io/anthropic',
    model: 'MiniMax-M3.1-Flash[1m]',
    keyVar: 'MINIMAX_API_KEY',
    tier: 'fast',
    family: 'minimax',
    price: { input: 0.15, output: 0.6, cached: 0.015 },
    extraEnv: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '524288' },
    notes: [
      'Price from platform.minimax.io/docs/pricing/overview: $0.15 input, $0.60 output, $0.015 cached read, per million tokens.',
      'The Claude Code guide calls the key an "M Plan API key". The Anthropic SDK page shows the same address with a plain API key. That a pay-as-you-go key works with Claude Code is not confirmed here: try yours on one lane first.',
      'Accounts in mainland China use https://api.minimaxi.com/anthropic.',
      'The model always thinks; it cannot be switched off. It reads up to 1M tokens; 524288 is the compaction window MiniMax recommends.',
      SETTINGS_OVERRIDE,
    ],
    docs: 'https://platform.minimax.io/docs/m-plan/claude-code',
    checked: '2026-11-11',
  },
  {
    id: 'kimi',
    label: 'Kimi K3 (Moonshot)',
    baseUrl: 'https://api.moonshot.ai/anthropic',
    model: 'kimi-k3[1m]',
    keyVar: 'MOONSHOT_API_KEY',
    tier: 'fast',
    family: 'kimi',
    extraEnv: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000' },
    notes: [
      "No price: Kimi's price table does not load without JavaScript. Copy it from platform.kimi.ai/docs/pricing/chat into price: so the cost meter and a budget can count this agent.",
      "Kimi's example puts the HAIKU tier on kimi-k2.7-code. K2 models closed to new users on 31 October and retire by the end of December, so every slot here is kimi-k3.",
      "Kimi's example also sets CLAUDE_CODE_EFFORT_LEVEL to max. It is left out because it raises what a turn costs; add it to env if you want it.",
      'A pay-per-token API key is billed apart from a Kimi or Kimi Code subscription; a subscription does not work here.',
      SETTINGS_OVERRIDE,
    ],
    docs: 'https://platform.kimi.ai/docs/guide/claude-code-kimi',
    checked: '2026-11-11',
  },
  {
    id: 'glm',
    label: 'GLM-5.3 Flash (Z.ai)',
    baseUrl: 'https://api.z.ai/api/anthropic',
    model: 'glm-5.3-flash[1m]',
    keyVar: 'ZAI_API_KEY',
    tier: 'fast',
    family: 'glm',
    price: { input: 0.15, output: 0.5, cached: 0.03 },
    extraEnv: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000', API_TIMEOUT_MS: '3000000' },
    notes: [
      'Price from docs.z.ai/guides/overview/pricing: $0.15 input, $0.50 output, $0.03 cached read, per million tokens.',
      "Z.ai documents this address only for its Coding Plan. The plan's terms limit its quota to tools Z.ai lists and reserve the right to restrict access through SDKs; agent-ide driving Claude Code is not on that list. Read the terms before you use a plan key: this recipe does not recommend one.",
      'GLM-4.7-Flash and GLM-4.5-Flash are listed as free. That this address takes them on a key that is not a plan key is not confirmed here.',
      SETTINGS_OVERRIDE,
    ],
    docs: 'https://docs.z.ai/devpack/tool/claude',
    checked: '2026-11-11',
  },
  {
    id: 'ollama',
    label: 'A model on your machine (Ollama)',
    baseUrl: 'http://localhost:11434',
    model: 'qwen2.5:14b',
    tier: 'local',
    family: 'ollama',
    extraEnv: { ANTHROPIC_AUTH_TOKEN: 'ollama' },
    notes: [
      'No key and no bill. Needs Ollama 0.14 or newer; ANTHROPIC_AUTH_TOKEN is a placeholder that Ollama does not check. Pull the model first: ollama pull qwen2.5:14b.',
      'Small models write poorly: use this to try agent-ide out and for mechanical lanes.',
      'The address is read where the agent runs: for an ssh:// workspace localhost is the server, so name a model server that the server can reach.',
      SETTINGS_OVERRIDE,
    ],
    docs: 'https://docs.ollama.com/api/anthropic-compatibility',
    checked: '2026-11-11',
  },
  {
    id: 'openrouter',
    label: 'Free models (OpenRouter)',
    baseUrl: 'https://openrouter.ai/api',
    model: 'z-ai/glm-5.3:free',
    keyVar: 'OPENROUTER_API_KEY',
    tier: 'fast',
    family: 'glm',
    price: { input: 0, output: 0, cached: 0 },
    extraEnv: { ANTHROPIC_API_KEY: '' },
    notes: [
      "A free account's key is enough. The free limits are small and change: see openrouter.ai/docs/api/reference/limits.",
      "ANTHROPIC_API_KEY is set empty, as OpenRouter's guide asks, so no Anthropic key of yours goes there.",
      'On 2026-12-17 other free models with tool calls were nvidia/nemotron-3-ultra-550b-a55b:free and nvidia/nemotron-3.5-lightning:free. Free models may handle tools badly: try one lane first.',
    ],
    docs: 'https://openrouter.ai/docs/guides/coding-agents/claude-code-integration',
    checked: '2026-12-17',
  },
];

/** An agent that signs in with its own program and keeps that sign-in itself: its block holds no key. */
export type SignedIn = {
  id: string;
  label: string;
  command: string;
  args: string[];
  /** The command is node and its one argument the bridge that `npm run build` makes, whose path the person gives. */
  bridged?: true;
  tier?: Tier;
  family?: string;
  env?: Record<string, string>;
  /** Two entries in place of one, so Auto has something to switch between: what each adds to `env`. */
  ladder?: { fast: Record<string, string>; strong: Record<string, string> };
  /** For a second account of the same service: the variable that moves the sign-in to another folder, and the command that signs in there. */
  account?: { variable: string; signIn: string };
  notes: string[];
  docs: string;
  checked: string;
};

/** OpenCode allows everything unless it is told otherwise: every action asks, but for reading and searching. */
const OPENCODE_ASKS = JSON.stringify({
  permissions: [
    { action: '*', resource: '*', effect: 'ask' },
    { action: 'read', resource: '*', effect: 'allow' },
    { action: 'read', resource: '*.env', effect: 'ask' },
    { action: 'glob', resource: '*', effect: 'allow' },
    { action: 'grep', resource: '*', effect: 'allow' },
  ],
});

export const SIGNED_IN: readonly SignedIn[] = [
  {
    id: 'claude',
    label: 'Claude Code (your plan)',
    command: 'node',
    args: [],
    bridged: true,
    family: 'claude',
    env: { ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '' },
    ladder: { fast: { ANTHROPIC_MODEL: 'sonnet', CLAUDE_CODE_EFFORT_LEVEL: 'medium' }, strong: { ANTHROPIC_MODEL: 'opus', CLAUDE_CODE_EFFORT_LEVEL: 'high' } },
    account: { variable: 'CLAUDE_CONFIG_DIR', signIn: 'claude' },
    notes: [
      'Runs the Claude Code installed where the agent runs, signed in by you: Accounts, then Start Claude Code and /login. Turns count against your plan.',
      'Anthropic lets a plan be used by Claude Code itself, not through the Agent SDK. A product that runs Claude Code for others has to accept its Commercial Terms.',
      'Every change asks you, except what your own Claude settings already allow. The repository\'s settings, hooks and MCP servers are not loaded.',
      'The two empty variables keep a key in your shell from paying instead of the plan; remove them to use the key.',
      'Two entries: claude-fast (Sonnet, medium effort) for small tasks, claude (Opus, high effort) for large ones. Auto switches between them.',
    ],
    docs: 'https://code.claude.com/docs/en/legal-and-compliance',
    checked: '2026-12-17',
  },
  {
    id: 'codex',
    label: 'Codex (your ChatGPT plan)',
    command: 'npx',
    args: ['-y', '@agentclientprotocol/codex-acp@2.16.1'],
    family: 'gpt',
    env: { INITIAL_AGENT_MODE: 'read-only' },
    ladder: { fast: { CODEX_CONFIG: '{"model_reasoning_effort":"low"}' }, strong: { CODEX_CONFIG: '{"model_reasoning_effort":"high"}' } },
    account: { variable: 'CODEX_HOME', signIn: 'npx -y @openai/codex login' },
    notes: [
      'Uses the sign-in of codex login: Accounts, then Sign in to ChatGPT. OpenAI allows this in apps that run on your machine, not in hosted ones.',
      "read-only mode asks before every change. Without it Codex's own default changes files in the worktree without asking.",
      'Two entries: codex-fast (low reasoning effort) for small tasks, codex (high) for large ones. Auto switches between them.',
    ],
    docs: 'https://github.com/agentclientprotocol/codex-acp',
    checked: '2026-12-17',
  },
  {
    id: 'copilot',
    label: 'GitHub Copilot',
    command: 'npx',
    args: ['-y', '@github/copilot@1.0.128', '--acp'],
    notes: ['Sign in first: Accounts, then Start Copilot and /login. There is a free plan with monthly limits.', 'It asks before it runs tools.'],
    docs: 'https://github.com/github/copilot-cli',
    checked: '2026-12-17',
  },
  {
    id: 'antigravity',
    label: 'Google Antigravity',
    command: 'agy',
    args: ['acp'],
    tier: 'strong',
    family: 'gemini',
    notes: [
      'Needs the Antigravity CLI, signed in with your Google account: Accounts, then Start Antigravity.',
      'What it asks about follows its own permission preset, not the cockpit: by default it runs sandboxed commands without asking. Check /config in agy.',
    ],
    docs: 'https://antigravity.google/docs/cli-getting-started',
    checked: '2026-12-17',
  },
  {
    id: 'opencode',
    label: 'OpenCode (free and other keys)',
    command: 'opencode',
    args: ['acp'],
    env: { OPENCODE_CONFIG_CONTENT: OPENCODE_ASKS, OPENCODE_DISABLE_PROJECT_CONFIG: '1' },
    notes: [
      'Needs OpenCode 2, with a provider connected: Accounts, then Start OpenCode and /connect. It uses the model set in your OpenCode config.',
      "OpenCode allows everything by default, so these rules make it ask, and the repository's own config is not loaded. Checked in OpenCode's source, not run here: see that one lane asks.",
    ],
    docs: 'https://v2.opencode.ai/permissions',
    checked: '2026-12-17',
  },
];

/**
 * The agents of a service that signs in by itself: one, or a fast and a strong one. `account` is the folder of a second
 * account, `bridge` the file a bridged one runs.
 */
export function signedInSpecs(agent: SignedIn, o: { name?: string; account?: string; bridge?: string } = {}): AgentSpec[] {
  const account = agent.account === undefined || o.account === undefined || o.account === '' ? {} : { [agent.account.variable]: fullPath(o.account, 'account folder') };
  const name = o.name ?? agent.id;
  const args = agent.bridged === true ? [bridgePath(o.bridge ?? '')] : agent.args;
  const spec = (id: string, tier: Tier | undefined, more: Record<string, string> = {}): AgentSpec => {
    const env = { ...agent.env, ...more, ...account };
    return {
      id,
      command: agent.command,
      args,
      ...(tier === undefined ? {} : { tier }),
      ...(agent.family === undefined ? {} : { family: agent.family }),
      ...(Object.keys(env).length === 0 ? {} : { env }),
    };
  };
  if (agent.ladder === undefined) return [spec(name, agent.tier)];
  return [spec(`${name}-fast`, 'fast', agent.ladder.fast), spec(name, 'strong', agent.ladder.strong)];
}

/** The block of those agents for `.cockpit.yml`. */
export function signedInBlock(agent: SignedIn, o: { name?: string; account?: string; bridge?: string } = {}): string {
  return signedInSpecs(agent, o)
    .map((spec) => agentEntry(spec.id, spec))
    .join('');
}

/** The command that signs a second account in, in its own folder; undefined for a service that has no such folder. */
export function accountSignIn(agent: SignedIn, folder: string): string | undefined {
  if (agent.account === undefined) return undefined;
  return `mkdir -p ${shQuote(folder)} && ${agent.account.variable}=${shQuote(folder)} ${agent.account.signIn}`;
}

const MODEL_SLOTS = [
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL',
];

/** The agent that points Claude's adapter at an endpoint. It names the shell variable that holds the key, never the key. */
export function endpointSpec(endpoint: Endpoint, options: { name?: string; model?: string; baseUrl?: string } = {}): AgentSpec {
  const model = options.model === undefined ? endpoint.model : modelName(options.model);
  return {
    id: options.name ?? endpoint.id,
    command: 'npx',
    args: ['-y', CLAUDE_ADAPTER],
    tier: endpoint.tier,
    ...(endpoint.family === undefined ? {} : { family: endpoint.family }),
    ...(endpoint.price === undefined ? {} : { price: endpoint.price }),
    env: {
      ANTHROPIC_BASE_URL: options.baseUrl === undefined ? endpoint.baseUrl : address(options.baseUrl),
      ...Object.fromEntries(MODEL_SLOTS.map((slot) => [slot, model])),
      ...endpoint.extraEnv,
    },
    ...(endpoint.keyVar === undefined ? {} : { envPass: [`ANTHROPIC_AUTH_TOKEN=$${endpoint.keyVar}`] }),
  };
}

/** Its entry for the `agents:` list of `.cockpit.yml`. */
export function agentBlock(endpoint: Endpoint, options: { name?: string; model?: string; baseUrl?: string } = {}): string {
  const spec = endpointSpec(endpoint, options);
  return agentEntry(spec.id, spec);
}

/** What to know before using Manus through the bridge. The window shows them above the block; GUIDE.md says the same at more length. */
export const MANUS_NOTES: readonly string[] = [
  'Manus runs in its own cloud and sees only the text of the prompt, which goes to its servers: as a critic it is sent the diffs of the changes it reviews. It reads and writes none of your files, so use it to answer and to review, not to write code: a run picks it as a critic and never as a writer.',
  'Files it attaches are saved under manus-output/ in the lane, never over a file that is already there, and show among the lane\'s changes like any other file.',
  'An action it asks you to confirm comes to you as a permission request. A question it asks ends the turn: your next prompt answers it. Anything else it waits for is yours to decide in Manus, at the task address the lane prints.',
  'Manus counts credits, not tokens. The cost meter shows nothing for it, and a run with a budget cannot use it.',
  'The bridge is the one file that npm run build makes in out/manus-acp/. Copy it to the machine where the agent runs; that machine needs Node 22. It was written from the Manus API documentation of 2026-11-11 and tried against a local copy of the API only: try your key on one small task first.',
];

/**
 * An entry that starts the Manus bridge (`out/manus-acp/main.mjs`, made by `npm run build`) with the key taken from the shell.
 * It is marked `worktree: false`: Manus sees no file of the lane, so a run uses it as a critic and nothing else.
 */
export function manusBlock(o: { bridge: string; name?: string; profile?: string }): string {
  const profile = profileOf(o.profile);
  return agentEntry(o.name ?? 'manus', {
    command: 'node',
    args: [bridgePath(o.bridge)],
    tier: 'strong',
    family: 'manus',
    worktree: false,
    env: profile === undefined ? undefined : { MANUS_AGENT_PROFILE: profile },
    envPass: ['MANUS_API_KEY'],
  });
}

/** Any other Anthropic-compatible server. Its tier is a guess (a cheap worker) that the person edits in the block. */
export function customEndpoint(baseUrl: string, model: string, keyVar: string): Endpoint {
  return { id: 'custom', baseUrl: address(baseUrl), model: modelName(model), keyVar: keyVariable(keyVar), tier: 'fast' };
}

/** Refusals never repeat the value: it may be a key that was pasted into the wrong field. */
function address(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('address must be an http or https URL');
  }
  const plain = (url.protocol === 'http:' || url.protocol === 'https:') && url.username === '' && url.password === '' && url.search === '' && url.hash === '';
  if (!plain) throw new Error('address must be an http or https URL with no user, password or query: a key does not belong in this file');
  return value;
}

/** Where the agent runs is where the file is read, so it must be a full path; it is one line. Refusals never repeat it. */
function bridgePath(value: string): string {
  return fullPath(value, 'bridge');
}

function fullPath(value: string, what: 'bridge' | 'account folder'): string {
  if (/^\/[^\r\n]+$/.test(value)) return value;
  const example = what === 'bridge' ? 'the file npm run build made, such as /path/to/agent-ide/out/manus-acp/main.mjs' : 'a folder, such as /home/you/.codex-work';
  throw new Error(`${what} must be the full path of ${example}, on one line`);
}

function modelName(value: string): string {
  if (value.trim() === '' || /[\r\n]/.test(value)) throw new Error('model must be one line that is not blank');
  return value;
}

/** Of the forms an `envPass` entry takes, a bare name is the one whose source is itself. */
function keyVariable(value: string): string {
  if (passedVariable(value)?.from !== value) throw new Error('key variable must be the name of a shell variable (letters, digits and _), never the key itself');
  return value;
}
