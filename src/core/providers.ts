import { agentEntry } from './agent-entry';
import type { Price, Tier } from './agent-session';
import { passedVariable } from './env-pass';
import { profileOf } from './manus-profile';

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

/** An entry for the `agents:` list. It names the shell variable that holds the key and never holds the key. */
export function agentBlock(endpoint: Endpoint, options: { name?: string; model?: string; baseUrl?: string } = {}): string {
  const model = options.model === undefined ? endpoint.model : modelName(options.model);
  return agentEntry(options.name ?? endpoint.id, {
    command: 'npx',
    args: ['-y', CLAUDE_ADAPTER],
    tier: endpoint.tier,
    family: endpoint.family,
    price: endpoint.price,
    env: {
      ANTHROPIC_BASE_URL: options.baseUrl === undefined ? endpoint.baseUrl : address(options.baseUrl),
      ...Object.fromEntries(MODEL_SLOTS.map((slot) => [slot, model])),
      ...endpoint.extraEnv,
    },
    envPass: endpoint.keyVar === undefined ? undefined : [`ANTHROPIC_AUTH_TOKEN=$${endpoint.keyVar}`],
  });
}

/** What to know before using Manus through the bridge. The window shows them above the block; the README says the same at more length. */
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
  if (!/^\/[^\r\n]+$/.test(value)) throw new Error('bridge must be the full path of the file npm run build made, on one line, such as /path/to/agent-ide/out/manus-acp/main.mjs');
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
