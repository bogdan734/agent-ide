import { AGENT_NAME, agentEntry } from './agent-entry';

/** The ACP project's own list of agents. The only address the cockpit fetches by itself. */
export const REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 2 * 1024 * 1024;

export type RegistryAgent = {
  id: string;
  name: string;
  version: string;
  description: string;
  license: string;
  website?: string;
  repository?: string;
  launch: { command: string; args: string[]; env?: Record<string, string> };
  /** Set for an agent that ships only as a program to install: where to get it. Its command name is a guess to check. */
  install?: string;
};

export type Registry = {
  agents: RegistryAgent[];
  /** Entries that are not listed, with the reason. A feed that other people edit must not lose every agent over one bad entry. */
  skipped: { id: string; reason: string }[];
};

type Mapping = Record<string, unknown>;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseRegistry(json: unknown): Registry {
  if (!isMapping(json) || !Array.isArray(json.agents)) throw problem('the answer must be an object with an "agents" list');
  const registry: Registry = { agents: [], skipped: [] };
  json.agents.forEach((raw: unknown, index: number) => {
    try {
      registry.agents.push(parseAgent(raw));
    } catch (error) {
      const id = isMapping(raw) && typeof raw.id === 'string' ? raw.id : `#${index}`;
      registry.skipped.push({ id, reason: error instanceof Error ? error.message : String(error) });
    }
  });
  return registry;
}

/** An entry for the `agents:` list that starts this agent. It holds no tier, price or key: the registry knows none of them. */
export function registryBlock(agent: RegistryAgent, options: { name?: string } = {}): string {
  return agentEntry(options.name ?? agent.id, agent.launch);
}

export async function fetchRegistry(get: typeof fetch = fetch): Promise<Registry> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(problem(`no answer from ${REGISTRY_URL} in ${TIMEOUT_MS / 1000} s`)), TIMEOUT_MS);
  try {
    const response = await get(REGISTRY_URL, { signal: controller.signal });
    if (!response.ok) throw problem(`${REGISTRY_URL} answered ${response.status}`);
    return parseRegistry(parseJson(await readCapped(response)));
  } finally {
    clearTimeout(timer);
  }
}

function problem(what: string): Error {
  return new Error(`registry: ${what}`);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw problem('the answer is not JSON');
  }
}

/** Stops reading at the cap instead of after it: a wrong answer must not fill memory first. */
async function readCapped(response: Response): Promise<string> {
  const tooBig = () => problem(`the answer is larger than ${MAX_BYTES / 1024 / 1024} MB`);
  const reader = response.body?.getReader();
  if (reader === undefined) {
    const text = await response.text();
    if (text.length > MAX_BYTES) throw tooBig();
    return text;
  }
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw tooBig();
    }
    text += decoder.decode(value, { stream: true });
  }
}

function parseAgent(raw: unknown): RegistryAgent {
  if (!isMapping(raw)) throw new Error('an entry must be an object');
  const id = text(raw.id, 'id');
  if (!AGENT_NAME.test(id)) throw new Error('id cannot be an agent name (letters, digits, "-", "_" and ".")');
  const website = httpsLink(raw.website);
  const repository = httpsLink(raw.repository);
  const start = parseDistribution(raw.distribution);
  const install = start.binary ? (website ?? repository) : undefined;
  return {
    id,
    name: text(raw.name, 'name'),
    version: text(raw.version, 'version'),
    description: text(raw.description, 'description'),
    license: text(raw.license, 'license'),
    ...(website === undefined ? {} : { website }),
    ...(repository === undefined ? {} : { repository }),
    launch: start.launch,
    ...(install === undefined ? {} : { install }),
  };
}

/** Of the ways an agent can ship, the one that needs nothing installed by hand wins: npx, then uvx, then a binary. */
function parseDistribution(value: unknown): { launch: RegistryAgent['launch']; binary: boolean } {
  if (!isMapping(value)) throw new Error('distribution must be an object');
  if (value.npx !== undefined) return { launch: launchOf('npx', ['-y'], value.npx), binary: false };
  if (value.uvx !== undefined) return { launch: launchOf('uvx', [], value.uvx), binary: false };
  if (value.binary !== undefined) return { launch: binaryLaunch(value.binary), binary: true };
  throw new Error(`distribution has no kind this cockpit can start (${Object.keys(value).join(', ') || 'none listed'})`);
}

function launchOf(command: string, lead: string[], value: unknown): RegistryAgent['launch'] {
  if (!isMapping(value)) throw new Error(`${command} distribution must be an object`);
  const pkg = text(value.package, `${command} package`);
  if (/\s/.test(pkg) || pkg.startsWith('-')) throw new Error(`${command} package must be one name that does not start with "-"`);
  return withEnv({ command, args: [...lead, pkg, ...argList(value.args)] }, value.env);
}

/** A build for macOS or Linux, the first listed: those are where the cockpit and its servers run. */
function binaryLaunch(value: unknown): RegistryAgent['launch'] {
  const build = isMapping(value) ? Object.entries(value).find(([platform]) => !platform.startsWith('windows'))?.[1] : undefined;
  if (build === undefined) throw new Error('binary distribution has only a Windows build, which this cockpit does not run');
  if (!isMapping(build)) throw new Error('binary distribution entry must be an object');
  const command = text(build.cmd, 'binary cmd').split(/[\\/]/).pop() ?? '';
  if (command === '' || command.startsWith('-')) throw new Error('binary cmd must be a file name that does not start with "-"');
  return withEnv({ command, args: argList(build.args) }, build.env);
}

function withEnv(launch: RegistryAgent['launch'], value: unknown): RegistryAgent['launch'] {
  if (value === undefined || value === null) return launch;
  if (!isMapping(value)) throw new Error('env must be an object');
  const env: Record<string, string> = {};
  for (const [name, item] of Object.entries(value)) {
    if (!ENV_NAME.test(name)) throw new Error('env has a name that is not an environment variable name');
    if (typeof item !== 'string' || item.includes('\n')) throw new Error(`env ${name} must be a string on one line`);
    env[name] = item;
  }
  return Object.keys(env).length === 0 ? launch : { ...launch, env };
}

function argList(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) throw new Error('args must be a list of strings');
  return value;
}

/** A link is shown for the person to read, so only a plain https one is kept; anything else is dropped, never repaired. */
function httpsLink(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    return new URL(value).protocol === 'https:' ? value : undefined;
  } catch {
    return undefined;
  }
}

function text(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${what} must be a non-empty string`);
  return value;
}

function isMapping(value: unknown): value is Mapping {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
