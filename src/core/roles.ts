import type { AgentSpec, Tier } from './agent-session';
import { CONTEXT } from './chat-export';

export type Role = 'planner' | 'writer' | 'critic' | 'worker';
export type Preset = 'quick' | 'careful' | 'free';
/** `largeWriter` writes a large task instead of the writer: set when the rules picked the writer and a stronger agent exists. */
export type RoleAssignment = { roles: Partial<Record<Role, string>>; reasons: Partial<Record<Role, string>>; largeWriter?: string };

export type Size = 'small' | 'large';

// Words that say a task needs the strong model, in English, Russian and Ukrainian.
const HARD = /\b(?:architect|design|refactor|rewrite|migrat|debug|investigat|race condition|deadlock|security|vulnerab|performance|optimi[sz])|архитект|проект|рефактор|перепи[сш]|мигр|мігр|отлад|налагод|разбер|розбер|почему|чому|безопасн|безпек|оптимиз|оптиміз/i;
const LARGE_CHARS = 800;

/** How much model a task needs, read from its words: it costs no tokens, and a wrong guess is caught by the gate and escalation. */
export function sizeOf(prompt: string): Size {
  const task = prompt.split(CONTEXT)[0] as string; // a chat brought in as context does not make the task harder
  return task.length > LARGE_CHARS || HARD.test(task) ? 'large' : 'small';
}

type Pick = { agent: AgentSpec; reason: string };

const PRESET_ROLES: Record<Preset, Role[]> = {
  quick: ['writer', 'worker'],
  careful: ['planner', 'writer', 'critic', 'worker'],
  free: ['planner', 'writer', 'critic', 'worker'],
};
const RANK: Record<Tier, number> = { local: 0, fast: 1, strong: 2 };

const tierOf = (agent: AgentSpec): Tier => agent.tier ?? 'fast';
const familyOf = (agent: AgentSpec): string => agent.family ?? agent.id;
const inWorktree = (agent: AgentSpec): boolean => agent.worktree !== false;

/** The agent with the highest `rank`; the first in config order wins a tie. `agents` is not empty. */
function best(agents: AgentSpec[], rank: (agent: AgentSpec) => number): AgentSpec {
  return agents.reduce((top, agent) => (rank(agent) > rank(top) ? agent : top));
}

function pickPlanner(pool: AgentSpec[]): Pick {
  const agent = best(pool, (a) => RANK[tierOf(a)]);
  return { agent, reason: `highest tier available (${tierOf(agent)})` };
}

function pickWriter(pool: AgentSpec[]): Pick {
  const paid = pool.filter((a) => tierOf(a) !== 'local');
  const agent = best(paid.length > 0 ? paid : pool, (a) => -RANK[tierOf(a)]);
  return { agent, reason: paid.length > 0 ? `cheapest tier that is not local (${tierOf(agent)})` : 'only local agents are available' };
}

/** A second opinion should not come from the model that wrote the code: another family if there is one. */
function pickCritic(pool: AgentSpec[], writer: AgentSpec): Pick {
  const others = pool.filter((a) => a.id !== writer.id);
  if (others.length === 0) return { agent: writer, reason: 'only one agent: it reviews its own work' };
  const elsewhere = others.filter((a) => familyOf(a) !== familyOf(writer));
  const agent = best(elsewhere.length > 0 ? elsewhere : others, (a) => RANK[tierOf(a)]);
  return { agent, reason: elsewhere.length > 0 ? `another agent of another family (${familyOf(agent)}), highest tier` : 'another agent of the same family: no other family exists' };
}

function pickWorker(pool: AgentSpec[]): Pick {
  const agent = best(pool, (a) => -RANK[tierOf(a)]);
  return { agent, reason: `lowest tier (${tierOf(agent)})` };
}

/**
 * Who takes a lane over when the agent on it keeps failing: the first agent, in config order, of the next tier up that
 * the person has. An agent that does not work in the worktree never is: it would answer and change nothing.
 * Undefined when none is stronger. Throws for an unknown agent.
 */
export function escalate(agents: AgentSpec[], currentId: string): AgentSpec | undefined {
  const current = agents.find((a) => a.id === currentId);
  if (current === undefined) throw new Error(`unknown agent "${currentId}"`);
  const above = agents.filter((a) => RANK[tierOf(a)] > RANK[tierOf(current)] && inWorktree(a));
  if (above.length === 0) return undefined;
  const next = Math.min(...above.map((a) => RANK[tierOf(a)]));
  return above.find((a) => RANK[tierOf(a)] === next);
}

/**
 * Who takes a task over when its agent cannot start or dies: one not tried yet that works in the worktree. A local model
 * comes after the rest; then a family that was not tried, since a spent or signed-out plan takes all its agents with it;
 * then the closest tier, a stronger one before a weaker; then config order.
 */
export function fallback(agents: AgentSpec[], tried: string[]): AgentSpec | undefined {
  const used = agents.filter((a) => tried.includes(a.id));
  const families = new Set(used.map(familyOf));
  const last = used.find((a) => a.id === tried.at(-1));
  const from = RANK[last === undefined ? 'fast' : tierOf(last)];
  const score = (a: AgentSpec) => [tierOf(a) === 'local' ? 1 : 0, families.has(familyOf(a)) ? 1 : 0, Math.abs(RANK[tierOf(a)] - from), -RANK[tierOf(a)]];
  const order = (a: AgentSpec, b: AgentSpec) => score(a).reduce((difference, value, i) => difference || value - (score(b)[i] as number), 0);
  return agents.filter((a) => !tried.includes(a.id) && inWorktree(a)).sort(order)[0];
}

/**
 * Fills the roles a preset needs from the person's agents by fixed rules, and says why for each. `override` names
 * the agent for a role by id and wins. Config order breaks every tie. An agent that does not work in the worktree
 * (`worktree: false`) is picked as a critic only, and an override may give it the planner or the critic but not the
 * writer or the worker. Throws for an unknown agent, a role the preset does not have, no agents at all, no agent that
 * works in the worktree, and `free` without a local agent.
 */
export function assignRoles(agents: AgentSpec[], o: { preset: Preset; override?: Partial<Record<Role, string>>; prompt?: string }): RoleAssignment {
  if (agents.length === 0) throw new Error('there are no agents yet: sign in to one in Accounts, or name one in .cockpit.yml');
  const wanted = PRESET_ROLES[o.preset] as Role[] | undefined;
  if (wanted === undefined) throw new Error(`unknown preset "${o.preset}"`);
  for (const role of Object.keys(o.override ?? {}) as Role[]) {
    if (!wanted.includes(role)) throw new Error(`preset ${o.preset} has no ${role}`);
  }
  const pool = o.preset === 'free' ? agents.filter((a) => tierOf(a) === 'local') : agents;
  if (pool.length === 0) throw new Error('preset free needs an agent with tier local: add one or pick another preset');
  // A planner, a writer and a worker work in the repository; an agent that sees none of it only reviews what it is shown.
  const working = pool.filter(inWorktree);
  if (working.length === 0) throw new Error('no agent works in the worktree (worktree: false marks one that only answers), and the writer needs one');

  const forced = (role: Role): Pick | undefined => {
    const id = o.override?.[role];
    if (id === undefined) return undefined;
    const agent = agents.find((a) => a.id === id);
    if (agent === undefined) throw new Error(`unknown agent "${id}" for ${role}`);
    if ((role === 'writer' || role === 'worker') && !inWorktree(agent)) throw new Error(`agent "${id}" does not work in the worktree, so it cannot be the ${role}`);
    return { agent, reason: 'you chose it' };
  };
  let writer = forced('writer') ?? pickWriter(working);
  const strongest = best(working, (a) => RANK[tierOf(a)]);
  let largeWriter = o.override?.writer === undefined && RANK[tierOf(strongest)] > RANK[tierOf(writer.agent)] ? strongest : undefined;
  // a quick run has one task, so it is sized now; a careful run's planner sizes each of its tasks
  if (o.preset === 'quick' && largeWriter !== undefined && o.prompt !== undefined && sizeOf(o.prompt) === 'large') {
    writer = { agent: largeWriter, reason: `a large task: the highest tier (${tierOf(largeWriter)})` };
    largeWriter = undefined;
  }
  const picks: [Role, Pick | undefined][] = [
    ['planner', wanted.includes('planner') ? (forced('planner') ?? pickPlanner(working)) : undefined],
    ['writer', writer],
    ['critic', wanted.includes('critic') ? (forced('critic') ?? pickCritic(pool, writer.agent)) : undefined],
    ['worker', forced('worker') ?? pickWorker(working)],
  ];
  const result: RoleAssignment = { roles: {}, reasons: {}, ...(largeWriter === undefined ? {} : { largeWriter: largeWriter.id }) };
  for (const [role, pick] of picks) {
    if (pick === undefined) continue;
    result.roles[role] = pick.agent.id;
    result.reasons[role] = pick.reason;
  }
  return result;
}
