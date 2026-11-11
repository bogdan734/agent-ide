import { passedVariable, type Price, type Tier } from './agent-session';

/** The adapter that runs Claude Code for every recipe. Pinned because it receives the key; the same pin as in the README. */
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
];

const MODEL_SLOTS = [
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL',
];

const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const PLAIN = /^-?[A-Za-z][A-Za-z0-9_./:=$[\]+-]*$/;
const NOT_A_STRING = /^(true|false|null|yes|no|on|off|y|n)$/i;

/** One entry for the `agents:` list of `.cockpit.yml`, indented to be pasted under it. It names the shell variable that holds the key and never holds the key. */
export function agentBlock(endpoint: Endpoint, options: { name?: string; model?: string; baseUrl?: string } = {}): string {
  const name = options.name ?? endpoint.id;
  if (!AGENT_NAME.test(name)) throw new Error('agent name must be letters, digits, "-", "_" or ".", and start with a letter or a digit');
  const model = options.model === undefined ? endpoint.model : modelName(options.model);
  const env: Record<string, string> = {
    ANTHROPIC_BASE_URL: options.baseUrl === undefined ? endpoint.baseUrl : address(options.baseUrl),
    ...Object.fromEntries(MODEL_SLOTS.map((slot) => [slot, model])),
    ...endpoint.extraEnv,
  };
  const lines = [`  ${name}:`, '    command: npx', '    args:', '      - -y', `      - ${scalar(CLAUDE_ADAPTER)}`, `    tier: ${endpoint.tier}`];
  if (endpoint.family !== undefined) lines.push(`    family: ${scalar(endpoint.family)}`);
  if (endpoint.price !== undefined) {
    lines.push('    price:', `      input: ${endpoint.price.input}`, `      output: ${endpoint.price.output}`, `      cached: ${endpoint.price.cached}`);
  }
  lines.push('    env:', ...Object.entries(env).map(([key, value]) => `      ${key}: ${scalar(value)}`));
  if (endpoint.keyVar !== undefined) lines.push('    envPass:', `      - ANTHROPIC_AUTH_TOKEN=$${endpoint.keyVar}`);
  return `${lines.join('\n')}\n`;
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

function modelName(value: string): string {
  if (value.trim() === '' || /[\r\n]/.test(value)) throw new Error('model must be one line that is not blank');
  return value;
}

/** Of the forms an `envPass` entry takes, a bare name is the one whose source is itself. */
function keyVariable(value: string): string {
  if (passedVariable(value)?.from !== value) throw new Error('key variable must be the name of a shell variable (letters, digits and _), never the key itself');
  return value;
}

/** Plain when that is certain to read back as the same string, else JSON-quoted, which YAML also reads as a double-quoted string. */
function scalar(value: string): string {
  return PLAIN.test(value) && !value.endsWith(':') && !NOT_A_STRING.test(value) ? value : JSON.stringify(value);
}
