import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { TIERS, type AgentSpec, type Price, type Tier } from './agent-session';
import { passedVariable } from './env-pass';
import { currentBranch } from './git';
import type { Runner } from './runner-types';
import { inspectFolder } from './setup';

export type CockpitConfig = {
  gate: string;
  base: string;
  agents: Record<string, AgentSpec>;
  /** Edits inside a lane's worktree are accepted without asking. Absent means they are asked for. */
  autoAcceptEdits?: true;
  /** There is no `.cockpit.yml`: the agents are the ones found and the check is what the folder's files suggest. */
  detected?: true;
};

/** Finds the agents of the machine that holds the folder, for a folder that names none. */
export type Detect = (runner: Runner) => Promise<Record<string, AgentSpec>>;

/** What a person has to see before the cockpit runs anything from `.cockpit.yml`. Plain JSON. */
export type ConfigSummary = {
  gate: string;
  base: string;
  agents: { name: string; command: string; args: string[]; env: { name: string; value: string }[]; envPass: string[]; price?: Price }[];
  /** Present when edits inside a lane's worktree are accepted without asking. It is part of the fingerprint then, and of nothing while it is off. */
  autoAcceptEdits?: true;
  /** Present without a `.cockpit.yml`: only the check comes from the folder then. */
  detected?: true;
  /**
   * A hash of what the folder makes the cockpit run: it changes when any of that does, and only then. With a config, the
   * gate and the agents and what they are priced at; without one, the check alone, as the agents are the person's own.
   */
  fingerprint: string;
};

export function summarize(config: CockpitConfig): ConfigSummary {
  const agents = Object.entries(config.agents).map(([name, spec]) => ({
    name,
    command: spec.command,
    args: spec.args,
    env: Object.entries(spec.env ?? {})
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([envName, value]) => ({ name: envName, value })),
    envPass: spec.envPass ?? [],
    ...(spec.price === undefined ? {} : { price: { input: spec.price.input, output: spec.price.output, cached: spec.price.cached } }),
  }));
  const byName = [...agents].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const accepting = config.autoAcceptEdits === true ? ({ autoAcceptEdits: true } as const) : {};
  const detected = config.detected === true ? ({ detected: true } as const) : {};
  const run = config.detected === true ? { gate: config.gate, ...detected } : { gate: config.gate, agents: byName, ...accepting };
  const fingerprint = createHash('sha256').update(JSON.stringify(run)).digest('hex');
  return { gate: config.gate, base: config.base, agents, ...accepting, ...detected, fingerprint };
}

const CONFIG_FILE = '.cockpit.yml';
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

type Mapping = Record<string, unknown>;

/**
 * Reads `<repoRoot>/.cockpit.yml` through the runner, so a server's file is read on the server. A folder without one
 * gets the agents `detect` finds; without `detect` the file is needed.
 */
export async function loadConfig(runner: Runner, repoRoot: string, detect?: Detect): Promise<CockpitConfig> {
  const file = `${repoRoot.replace(/\/+$/, '')}/${CONFIG_FILE}`;
  if (detect !== undefined && (await runner.exec(['test', '-e', file], { cwd: repoRoot })).code === 1) {
    const { check } = await inspectFolder(runner, repoRoot);
    return { gate: check, base: await defaultBase(runner, repoRoot), agents: await detect(runner), autoAcceptEdits: true, detected: true };
  }
  const read = await runner.exec(['cat', '--', file], { cwd: repoRoot });
  if (read.code !== 0) throw new Error(`cannot read ${file}: ${read.stderr.trim()}`);

  const doc = mapping(parseYaml(read.stdout), CONFIG_FILE);
  noUnknownKeys(doc, ['gate', 'base', 'agents', 'autoAcceptEdits'], CONFIG_FILE);
  const gate = text(doc.gate, 'gate');
  const agents = parseAgents(doc.agents);
  const base = doc.base === undefined ? await defaultBase(runner, repoRoot) : text(doc.base, 'base');
  if (doc.autoAcceptEdits !== undefined && typeof doc.autoAcceptEdits !== 'boolean') throw problem('autoAcceptEdits must be true or false');
  return { gate, base, agents, ...(doc.autoAcceptEdits === true ? { autoAcceptEdits: true as const } : {}) };
}

function problem(what: string): Error {
  return new Error(`${CONFIG_FILE}: ${what}`);
}

function parseYaml(source: string): unknown {
  try {
    return parse(source);
  } catch (error) {
    throw problem(error instanceof Error ? error.message : String(error));
  }
}

function mapping(value: unknown, what: string): Mapping {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw problem(`${what} must be a mapping`);
  return value as Mapping;
}

function noUnknownKeys(value: Mapping, allowed: string[], where: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw problem(`unknown key "${key}" in ${where} (allowed: ${allowed.join(', ')})`);
  }
}

function text(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw problem(`${what} must be a non-empty string`);
  return value;
}

function strings(value: unknown, what: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw problem(`${what} must be a list of strings (quote numbers)`);
  }
  return value as string[];
}

function parseAgents(value: unknown): Record<string, AgentSpec> {
  const entries = Object.entries(mapping(value, 'agents'));
  if (entries.length === 0) throw problem('agents must name at least one agent');
  return Object.fromEntries(entries.map(([id, spec]) => [id, parseAgent(id, spec)]));
}

function parseAgent(id: string, value: unknown): AgentSpec {
  const where = `agent "${id}"`;
  const spec = mapping(value, where);
  noUnknownKeys(spec, ['command', 'args', 'env', 'envPass', 'tier', 'family', 'worktree', 'price'], where);
  const agent: AgentSpec = {
    id,
    command: text(spec.command, `${where} command`),
    args: spec.args === undefined ? [] : strings(spec.args, `${where} args`),
  };
  if (spec.tier !== undefined) agent.tier = parseTier(spec.tier, where);
  if (spec.family !== undefined) agent.family = text(spec.family, `${where} family`);
  if (spec.worktree !== undefined) {
    if (typeof spec.worktree !== 'boolean') throw problem(`${where} worktree must be true or false`);
    agent.worktree = spec.worktree;
  }
  if (spec.price !== undefined) agent.price = parsePrice(spec.price, where);
  if (spec.env !== undefined) agent.env = parseEnv(spec.env, where);
  if (spec.envPass !== undefined) {
    agent.envPass = strings(spec.envPass, `${where} envPass`);
    const handed = new Set<string>();
    for (const entry of agent.envPass) {
      const pass = passedVariable(entry);
      if (pass === undefined) throw problem(`${where} envPass: ${badPass(entry)}`);
      if (handed.has(pass.name)) throw problem(`${where}: ${pass.name} is passed twice`);
      handed.add(pass.name);
      if (agent.env?.[pass.name] !== undefined) throw problem(`${where}: ${pass.name} is in both env and envPass`);
    }
  }
  return agent;
}

/** Why an envPass entry is refused. Nothing after a `=` is repeated: it may be a secret pasted by mistake. */
function badPass(entry: string): string {
  const at = entry.indexOf('=');
  if (at === -1) return `"${entry}" is not an environment variable name`;
  return `"${entry.slice(0, at)}=…" must be NAME or NAME=$SHELL_VARIABLE (after the $ goes the name of a shell variable, never a value)`;
}

function parseTier(value: unknown, where: string): Tier {
  if (typeof value !== 'string' || !(TIERS as readonly string[]).includes(value)) throw problem(`${where} tier must be one of ${TIERS.join(', ')}`);
  return value as Tier;
}

/** `input` and `output` are required; cached input is read at the input price unless `cached` says otherwise. */
function parsePrice(value: unknown, where: string): Price {
  const fields = mapping(value, `${where} price`);
  noUnknownKeys(fields, ['input', 'output', 'cached'], `${where} price`);
  const input = rate(fields.input, `${where} price input`);
  const output = rate(fields.output, `${where} price output`);
  return { input, output, cached: fields.cached === undefined ? input : rate(fields.cached, `${where} price cached`) };
}

function rate(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw problem(`${what} must be a number of dollars per million tokens, zero or more`);
  return value;
}

/** Plain variables for the agent. Their values live in the file and are shown before anything runs: no secrets here, that is what `envPass` is for. */
function parseEnv(value: unknown, where: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, item] of Object.entries(mapping(value, `${where} env`))) {
    if (!ENV_NAME.test(name)) throw problem(`${where} env: "${name}" is not an environment variable name`);
    if (typeof item !== 'string') throw problem(`${where} env ${name} must be a string (quote it)`);
    if (item.includes('\n')) throw problem(`${where} env ${name} must be one line`);
    env[name] = item;
  }
  return env;
}

async function defaultBase(runner: Runner, repoRoot: string): Promise<string> {
  const branch = await currentBranch(runner, repoRoot);
  if (branch === undefined) throw problem('base is not set and HEAD is detached: name the base branch');
  return branch;
}
