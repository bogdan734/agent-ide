import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import type { AgentSpec } from './agent-session';
import { currentBranch } from './git';
import type { Runner } from './runner-types';

export type CockpitConfig = { gate: string; base: string; agents: Record<string, AgentSpec> };

/** What a person has to see before the cockpit runs anything from `.cockpit.yml`. Plain JSON. */
export type ConfigSummary = {
  gate: string;
  base: string;
  agents: { name: string; command: string; args: string[]; envPass: string[] }[];
  /** A hash of the gate and the agents, everything that would run: it changes when any of that does, and only then. */
  fingerprint: string;
};

export function summarize(config: CockpitConfig): ConfigSummary {
  const agents = Object.entries(config.agents).map(([name, spec]) => ({
    name,
    command: spec.command,
    args: spec.args,
    envPass: spec.envPass ?? [],
  }));
  const byName = [...agents].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const fingerprint = createHash('sha256').update(JSON.stringify({ gate: config.gate, agents: byName })).digest('hex');
  return { gate: config.gate, base: config.base, agents, fingerprint };
}

const CONFIG_FILE = '.cockpit.yml';
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

type Mapping = Record<string, unknown>;

/** Reads `<repoRoot>/.cockpit.yml` through the runner, so a server's file is read on the server. */
export async function loadConfig(runner: Runner, repoRoot: string): Promise<CockpitConfig> {
  const file = `${repoRoot.replace(/\/+$/, '')}/${CONFIG_FILE}`;
  const read = await runner.exec(['cat', '--', file], { cwd: repoRoot });
  if (read.code !== 0) throw new Error(`cannot read ${file}: ${read.stderr.trim()}`);

  const doc = mapping(parseYaml(read.stdout), CONFIG_FILE);
  noUnknownKeys(doc, ['gate', 'base', 'agents'], CONFIG_FILE);
  const gate = text(doc.gate, 'gate');
  const agents = parseAgents(doc.agents);
  const base = doc.base === undefined ? await defaultBase(runner, repoRoot) : text(doc.base, 'base');
  return { gate, base, agents };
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
  noUnknownKeys(spec, ['command', 'args', 'envPass'], where);
  const agent: AgentSpec = {
    id,
    command: text(spec.command, `${where} command`),
    args: spec.args === undefined ? [] : strings(spec.args, `${where} args`),
  };
  if (spec.envPass !== undefined) {
    agent.envPass = strings(spec.envPass, `${where} envPass`);
    for (const name of agent.envPass) {
      if (!ENV_NAME.test(name)) throw problem(`${where} envPass: "${name}" is not an environment variable name`);
    }
  }
  return agent;
}

async function defaultBase(runner: Runner, repoRoot: string): Promise<string> {
  const branch = await currentBranch(runner, repoRoot);
  if (branch === undefined) throw problem('base is not set and HEAD is detached: name the base branch');
  return branch;
}
