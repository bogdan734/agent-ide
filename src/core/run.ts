import type { Cockpit, LaneState, LaneView } from './cockpit';
import { dollars, priceFor, sumCosts, type CostView, type Uncounted } from './cost';
import type { GateResult } from './gate';
import type { AgentSpec } from './agent-session';
import { escalate, fallback, type Preset, type Role, type RoleAssignment } from './roles';

/** One piece of a plan: what an agent does in a lane of its own. `claims` are the repo-relative paths it will change. */
/** A `large` task goes to the run's `largeWriter`. */
export type PlanTask = { title: string; claims: string[]; prompt: string; size?: 'large' };

/**
 * `planning` and `reviewing` are a planner and a critic answering; `awaiting-plan` and `awaiting-budget` wait for the person.
 * `review` is the end of a run that worked: its lanes are green and the person decides what to merge. A run never merges anything.
 */
export type RunState = 'planning' | 'awaiting-plan' | 'awaiting-budget' | 'writing' | 'gating' | 'reviewing' | 'review' | 'failed' | 'aborted';

export type RunStep = {
  kind: 'plan' | 'write' | 'gate' | 'critic';
  /** The lane the step ran in; a planner and a critic run in read-only lanes that are gone afterwards. */
  lane: string;
  /** The agent that did the step; a gate has none. */
  agent?: string;
  startedAt: number;
  endedAt?: number;
  /** A write or a plan: it worked. A gate: it passed. A critic: it passed the work, or asked for changes; none when it gave no verdict. */
  ok?: boolean;
  note?: string;
  /** What the person needs to see: a red gate's last lines, what the critic or the planner said. */
  output?: string;
};

/** Plain JSON, a snapshot: never mutate it. */
export type RunView = {
  id: string;
  prompt: string;
  preset: Preset;
  roles: RoleAssignment;
  state: RunState;
  /** What the person approved, or while the run waits for the approval, what the planner proposed. Not set for `quick`. */
  plan?: PlanTask[];
  steps: RunStep[];
  /** How many times the writers have been through the write and gate cycle, the one in progress included. */
  round: number;
  maxRounds: number;
  /** The budget in US dollars, when the run has one: it waits in `awaiting-budget` rather than start a step once this much is spent. */
  maxUsd?: number;
  /** What every lane of the run spent, the planner's and the critic's included. Read `cost.uncounted` before trusting `cost.usd`. */
  cost: CostView;
  /** Milliseconds since the epoch, as the steps' times; `endedAt` is set when the run reaches `review`, `failed` or `aborted`. */
  startedAt: number;
  endedAt?: number;
  error?: string;
};

export type RunRequest = { id: string; prompt: string; preset: Preset; roles: RoleAssignment; maxRounds?: number; maxUsd?: number };

/**
 * Runs a prompt through the roles of a preset: a planner splits it (the person approves the plan), writers do the tasks
 * in lanes of their own, the gate judges each lane, and a critic reads what is green. A red gate sends the writer another
 * turn, then hands the lane to a stronger agent. Quick is the writer and the gate only.
 */
export interface RunEngine {
  /**
   * Rejects, before anything is created, when the request cannot run: a bad or taken id, a missing or unknown agent for a role
   * the preset needs, an empty prompt, maxRounds below 1, a maxUsd that is not above zero, or a maxUsd with an agent that
   * has no price. Otherwise settles when the run ends in `review`, `failed` or
   * `aborted`; what went wrong shows in the run's `error`. Watch `onChange` meanwhile.
   */
  start(r: RunRequest): Promise<void>;
  /** Gives the planner's plan, or the person's edit of it, to a run in `awaiting-plan`, or `'reject'` ends the run as aborted. Throws for a plan that makes no sense: the run keeps waiting. */
  approvePlan(runId: string, plan: PlanTask[] | 'reject'): void;
  /**
   * Gives a run in `awaiting-budget` a new budget, which must be above what it has spent, and lets it go on. A budget is checked
   * between steps, never in the middle of a turn, so a run can end above it by what one round costs. It also fails a run whose
   * agents do not report their tokens, since then nothing is counted.
   */
  continue(runId: string, maxUsd: number): void;
  /** Stops the run: its lanes that are working, and the planner and the critic, are rejected. Lanes that are idle or gating stay. */
  abort(runId: string): Promise<void>;
  runs(): RunView[];
  /** Called with a fresh snapshot whenever a run changes. Returns the unsubscribe function. */
  onChange(cb: (view: RunView) => void): () => void;
  /** Ends every run that is going as aborted and leaves its lanes alone: the cockpit is closing. */
  close(): void;
}

type Writer = {
  task: PlanTask;
  number: number;
  lane: string;
  agent: string;
  /** The agents that have had this task, the one on it last. */
  tried: string[];
  /** Gates this lane has failed in a row. */
  redGates: number;
  /** The result of the gate that is red now. */
  failed?: GateResult;
};
type Work = {
  writer: Writer;
  prompt: string;
  /** A new lane for the writer, not a follow-up turn in its lane. */
  start: boolean;
};
type RunRecord = Omit<RunView, 'cost'> & {
  aborted: boolean;
  approval?: (plan: PlanTask[] | 'reject') => void;
  /** Set while the run waits for a budget: the person's new one, or `'stop'`. */
  extension?: (maxUsd: number | 'stop') => void;
  lanes: Set<string>;
};

const RUN_ID = /^[a-z0-9][a-z0-9-]{0,11}$/;
const NEEDS: Record<Preset, Role[]> = { quick: ['writer'], careful: ['planner', 'writer', 'critic'], free: ['planner', 'writer', 'critic'] };
const DEFAULT_ROUNDS = 3;
const MAX_TASKS = 8;
const GATE_TAIL_CHARS = 6000;
const DIFF_CHARS = 60_000;
// the shell's codes for a command that is not there or cannot be run: the check, not the work, is what failed
const CANNOT_RUN = [126, 127];
const WORKING: LaneState[] = ['starting', 'running', 'awaiting-permission', 'awaiting-answer'];
/** The states of a run that is still going: its lanes are the run's to work. */
export const ACTIVE_RUN_STATES: RunState[] = ['planning', 'awaiting-plan', 'awaiting-budget', 'writing', 'gating', 'reviewing'];
const FENCED_JSON = /```(?:json)?[ \t]*\n([\s\S]*?)```/;
const VERDICT = /^[ \t]*VERDICT:[ \t]*(pass|changes)\b.*$/im;

/** Thrown inside a run that was stopped, by the person or by a rejected plan: the run ends as aborted, not failed. */
class Stopped extends Error {}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n... (${text.length - max} more characters cut)`;
}

/** Waits for every promise, so no lane is left running behind a run that has failed, then throws the first failure. */
async function allSettled(promises: Promise<unknown>[]): Promise<void> {
  const failed = (await Promise.allSettled(promises)).find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failed !== undefined) throw failed.reason;
}

/** The tasks of a plan, copied, or the reason it makes no sense. */
function checkTasks(value: unknown): PlanTask[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('a plan needs at least one task');
  if (value.length > MAX_TASKS) throw new Error(`a plan has at most ${MAX_TASKS} tasks, not ${value.length}`);
  return value.map((item: unknown, index): PlanTask => {
    const { title, prompt, claims = [], size } = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    if (typeof title !== 'string' || title.trim() === '') throw new Error(`task ${index + 1} has no title`);
    if (typeof prompt !== 'string' || prompt.trim() === '') throw new Error(`task ${index + 1} has no prompt`);
    if (!Array.isArray(claims) || claims.some((path) => typeof path !== 'string' || path.startsWith('/') || path.split('/').includes('..'))) {
      throw new Error(`task ${index + 1}: claims must be a list of repo-relative paths`);
    }
    return { title: title.trim(), claims: [...(claims as string[])], prompt, ...(size === 'large' ? { size } : {}) };
  });
}

/** The `tasks` of the json the planner answered with: in its first fenced block, or the whole answer. */
function tasksIn(answer: string): unknown {
  let data: unknown;
  try {
    data = JSON.parse(FENCED_JSON.exec(answer)?.[1] ?? answer);
  } catch {
    throw new Error('it has no json block');
  }
  if (typeof data !== 'object' || data === null || !('tasks' in data)) throw new Error('its json has no "tasks" list');
  return data.tasks;
}

const plannerPrompt = (task: string): string =>
  [
    'Role: planner',
    'You plan work for coding agents. Each agent works alone in its own git worktree of this repository. Do not change any file.',
    'Split the task below into the fewest independent tasks that can be done in parallel without touching the same files. One task is fine for a small change.',
    'Answer with one fenced json block and nothing after it, in this shape:',
    '```json',
    '{"tasks":[{"title":"short name","claims":["paths this task will change"],"prompt":"complete instructions for the agent that does this task","size":"small"}]}',
    '```',
    'Set "size" to "large" only for a task that needs design, debugging or careful changes across files: it goes to a stronger, costlier model.',
    'Each prompt must stand on its own: the agent that gets it sees nothing else.',
    '',
    'Task:',
    task,
  ].join('\n');

const WHY_UNCOUNTED: Record<Uncounted['why'], string> = { unpriced: 'has no price', unreported: 'did not report its tokens' };

function checkBudget(maxUsd: unknown): number {
  if (typeof maxUsd !== 'number' || !Number.isFinite(maxUsd) || maxUsd <= 0) throw new Error(`maxUsd must be a number of dollars above zero, not ${String(maxUsd)}`);
  return maxUsd;
}

/** What an agent is told of a gate that failed. */
export const gateText = (result: GateResult): string =>
  `The gate command exited with code ${result.code}. The end of its output:\n${result.tail.slice(-GATE_TAIL_CHARS)}`;

class Engine implements RunEngine {
  private readonly records = new Map<string, RunRecord>();
  private readonly listeners = new Set<(view: RunView) => void>();

  constructor(private readonly cockpit: Cockpit) {}

  async start(r: RunRequest): Promise<void> {
    const run = this.admit(r);
    try {
      await this.execute(run);
    } catch (error) {
      if (run.aborted || error instanceof Stopped) this.update(run, { state: 'aborted' });
      else this.update(run, { state: 'failed', error: errorMessage(error) });
    }
  }

  approvePlan(runId: string, plan: PlanTask[] | 'reject'): void {
    const run = this.run(runId);
    if (run.state !== 'awaiting-plan' || run.approval === undefined) throw new Error(`run ${runId} is not waiting for a plan (it is ${run.state})`);
    const decided = plan === 'reject' ? plan : checkTasks(plan);
    const approve = run.approval;
    run.approval = undefined;
    approve(decided);
  }

  continue(runId: string, maxUsd: number): void {
    const run = this.run(runId);
    const resume = run.extension;
    if (run.state !== 'awaiting-budget' || resume === undefined) throw new Error(`run ${runId} is not waiting for a budget (it is ${run.state})`);
    const spent = this.cost(run).usd;
    if (checkBudget(maxUsd) <= spent) throw new Error(`the new budget must be above what the run has spent so far (${dollars(spent)})`);
    run.extension = undefined;
    resume(maxUsd);
  }

  async abort(runId: string): Promise<void> {
    const run = this.run(runId);
    if (!ACTIVE_RUN_STATES.includes(run.state)) return;
    this.halt(run);
    await Promise.all([...run.lanes].map((lane) => this.stop(lane)));
  }

  runs(): RunView[] {
    return [...this.records.values()].map((run) => this.view(run));
  }

  onChange(cb: (view: RunView) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  close(): void {
    for (const run of this.records.values()) if (ACTIVE_RUN_STATES.includes(run.state)) this.halt(run);
  }

  /** Checks the request and registers the run. */
  private admit(r: RunRequest): RunRecord {
    if (typeof r.id !== 'string' || !RUN_ID.test(r.id)) throw new Error(`invalid run id: "${r.id}" (use a-z, 0-9 and -, at most 12 characters)`);
    if (this.records.has(r.id)) throw new Error(`run ${r.id} already exists`);
    const needs = NEEDS[r.preset] as Role[] | undefined;
    if (needs === undefined) throw new Error(`unknown preset "${r.preset}"`);
    const agents = this.cockpit.agents();
    const spec = (role: Role): AgentSpec => {
      const id = r.roles.roles[role];
      if (id === undefined) throw new Error(`${r.preset} needs a ${role}`);
      const found = agents.find((agent) => agent.id === id);
      if (found === undefined) throw new Error(`unknown agent "${id}" for ${role}`);
      return found;
    };
    const large = r.preset === 'quick' || r.roles.largeWriter === undefined ? undefined : agents.find((agent) => agent.id === r.roles.largeWriter);
    const used = [...needs.map(spec), ...(large === undefined ? [] : [large])];
    if (typeof r.prompt !== 'string' || r.prompt.trim() === '') throw new Error('a run needs a prompt');
    const maxRounds = r.maxRounds ?? DEFAULT_ROUNDS;
    if (!Number.isInteger(maxRounds) || maxRounds < 1) throw new Error(`maxRounds must be a whole number of at least 1, not ${maxRounds}`);
    if (r.maxUsd !== undefined) {
      checkBudget(r.maxUsd);
      const unpriced = used.find((agent) => priceFor(agent) === undefined);
      if (unpriced !== undefined) {
        throw new Error(`agent "${unpriced.id}" has no price, so a budget cannot be kept for it: add a price to .cockpit.yml, or start the run without a budget`);
      }
    }

    const run: RunRecord = {
      id: r.id,
      prompt: r.prompt,
      preset: r.preset,
      roles: { ...r.roles, roles: { ...r.roles.roles }, reasons: { ...r.roles.reasons } },
      state: r.preset === 'quick' ? 'writing' : 'planning',
      steps: [],
      round: 0,
      maxRounds,
      maxUsd: r.maxUsd,
      startedAt: Date.now(),
      aborted: false,
      lanes: new Set(),
    };
    this.records.set(run.id, run);
    this.emit(run);
    return run;
  }

  private async execute(run: RunRecord): Promise<void> {
    const tasks = run.preset === 'quick' ? [{ title: 'the whole prompt', claims: [], prompt: run.prompt }] : await this.plan(run);
    const writer = this.agentFor(run, 'writer');
    const writers: Writer[] = tasks.map((task, index) => {
      const agent = task.size === 'large' ? (run.roles.largeWriter ?? writer) : writer;
      return { task, number: index + 1, lane: `${run.id}-${index + 1}`, agent, tried: [agent], redGates: 0 };
    });
    let work: Work[] = writers.map((w) => ({ writer: w, prompt: w.task.prompt, start: true }));

    for (let round = 1; ; round++) {
      await this.withinBudget(run);
      this.update(run, { state: 'writing', round });
      await allSettled(work.map((w) => this.write(run, w)));
      this.update(run, { state: 'gating' });
      await allSettled(work.map((w) => this.check(run, w.writer)));

      const red = writers.filter((w) => w.failed !== undefined);
      if (red.length > 0) {
        if (round >= run.maxRounds) throw new Error(`the gate is still red in ${red.map((w) => `lane ${w.lane}`).join(', ')} after ${round} rounds`);
        work = red.map((w) => this.retry(run, w));
        continue;
      }
      if (run.preset === 'quick') break;
      const feedback = await this.critique(run, writers, round);
      if (feedback === undefined) break;
      work = writers.map((w) => ({ writer: w, prompt: `A reviewer found problems in the work:\n${feedback}\nFix what concerns your task and leave the rest.`, start: false }));
    }
    this.update(run, { state: 'review' });
  }

  /** The planner's tasks as the person approved them. A plan that cannot be read becomes one task with the whole prompt. */
  private async plan(run: RunRecord): Promise<PlanTask[]> {
    const lane = `${run.id}-plan`;
    const agent = this.agentFor(run, 'planner');
    run.lanes.add(lane);
    const step = this.begin(run, { kind: 'plan', lane, agent });
    let said: string;
    try {
      said = await this.cockpit.consult({ id: lane, agent, prompt: plannerPrompt(run.prompt) });
    } catch (error) {
      this.end(run, step, { ok: false, note: errorMessage(error) });
      this.alive(run);
      throw new Error(`the planner ${agent} could not answer: ${errorMessage(error)}`);
    }
    this.alive(run);

    let tasks: PlanTask[];
    let note: string | undefined;
    try {
      tasks = checkTasks(tasksIn(said));
    } catch (error) {
      tasks = [{ title: 'the whole prompt', claims: [], prompt: run.prompt }];
      note = `the plan could not be read (${errorMessage(error)}): the whole prompt is one task`;
    }
    this.end(run, step, { ok: true, note, output: said });

    const decision = new Promise<PlanTask[] | 'reject'>((resolve) => {
      run.approval = resolve; // set before anyone is told, since a listener may answer at once
    });
    this.update(run, { plan: tasks, state: 'awaiting-plan' });
    const approved = await decision;
    if (approved === 'reject') throw new Stopped();
    this.update(run, { plan: approved });
    return approved;
  }

  /** A writer's turn. When its agent cannot start or dies, another one takes the task over in a new lane. */
  private async write(run: RunRecord, work: Work): Promise<void> {
    const { writer } = work;
    const failures: string[] = [];
    for (let next = work; ; ) {
      const why = await this.turn(run, next);
      if (why === undefined) return;
      failures.push(`${writer.agent}: ${why}`);
      const other = fallback(this.cockpit.agents(), writer.tried);
      if (other === undefined) throw new Error(`lane ${writer.lane}: no agent could do the task. ${failures.join('; ')}`);
      this.move(run, writer, other.id);
      // the new lane starts from the base, so a follow-up turn has to say the task too
      next = { writer, start: true, prompt: work.start ? work.prompt : `${writer.task.prompt}\n\n${work.prompt}` };
    }
  }

  /** One turn of a writer in its lane: why its agent could not do it, or nothing when it did. */
  private async turn(run: RunRecord, w: Work): Promise<string | undefined> {
    const { writer } = w;
    this.alive(run);
    run.lanes.add(writer.lane);
    const step = this.begin(run, { kind: 'write', lane: writer.lane, agent: writer.agent });
    try {
      if (w.start) await this.cockpit.startLane({ id: writer.lane, agent: writer.agent, prompt: w.prompt, claims: writer.task.claims });
      else await this.cockpit.prompt(writer.lane, w.prompt);
    } catch (error) {
      this.end(run, step, { ok: false, note: errorMessage(error) });
      throw error;
    }
    this.alive(run);
    const lane = this.lane(writer.lane);
    // a lane in review with an error had no turn: its agent did not start again
    const why = lane.state === 'failed' ? `failed: ${lane.error}` : lane.state === 'review' ? lane.error : undefined;
    if (lane.state !== 'review' && lane.state !== 'failed') {
      this.end(run, step, { ok: false, note: `ended in state ${lane.state}` });
      throw new Error(`lane ${writer.lane} ended in state ${lane.state}`);
    }
    this.end(run, step, why === undefined ? { ok: true } : { ok: false, note: why });
    return why;
  }

  private move(run: RunRecord, writer: Writer, agent: string): void {
    writer.tried.push(agent);
    Object.assign(writer, { lane: `${run.id}-${writer.number}${String.fromCharCode(96 + writer.tried.length)}`, agent, redGates: 0, failed: undefined });
  }

  /** Gates a writer's lane. One with no change of its own has nothing to check: its agent answered. */
  private async check(run: RunRecord, writer: Writer): Promise<void> {
    if ((await this.cockpit.review(writer.lane)).length > 0) return this.gate(run, writer);
    Object.assign(writer, { redGates: 0, failed: undefined });
  }

  private async gate(run: RunRecord, writer: Writer): Promise<void> {
    this.alive(run);
    const step = this.begin(run, { kind: 'gate', lane: writer.lane });
    let result: GateResult;
    try {
      result = await this.cockpit.runGate(writer.lane);
    } catch (error) {
      this.end(run, step, { ok: false, note: errorMessage(error) });
      throw error;
    }
    this.alive(run);
    writer.failed = result.ok ? undefined : result;
    writer.redGates = result.ok ? 0 : writer.redGates + 1;
    this.end(run, step, result.ok ? { ok: true } : { ok: false, note: `exit code ${result.code}`, output: result.tail });
  }

  /** What to do for a writer whose gate is red: one more turn in its lane, then a stronger agent in a new lane that is told what failed. */
  private retry(run: RunRecord, writer: Writer): Work {
    const failed = writer.failed;
    if (failed === undefined) throw new Error(`lane ${writer.lane} has no red gate to retry`);
    const untried = this.cockpit.agents().filter((agent) => agent.id === writer.agent || !writer.tried.includes(agent.id));
    const stronger = writer.redGates >= 2 && !CANNOT_RUN.includes(failed.code) ? escalate(untried, writer.agent) : undefined;
    if (stronger === undefined) {
      return { writer, start: false, prompt: `The gate failed.\n${gateText(failed)}\nFix the work so that the gate passes.` };
    }
    const earlier = `${writer.agent} (lane ${writer.lane})`;
    this.move(run, writer, stronger.id);
    return { writer, start: true, prompt: `${writer.task.prompt}\n\nAn earlier attempt by ${earlier} failed the gate.\n${gateText(failed)}` };
  }

  /**
   * Has the critic read the green lanes. Gives what the writers should fix when it asks for changes and a round is left;
   * nothing when it passes the work, gives no verdict in the format (the person then reads what it said), or the rounds are used up.
   */
  private async critique(run: RunRecord, writers: Writer[], round: number): Promise<string | undefined> {
    await this.withinBudget(run);
    this.update(run, { state: 'reviewing' });
    const lane = `${run.id}-crit${round}`;
    const agent = this.agentFor(run, 'critic');
    run.lanes.add(lane);
    const step = this.begin(run, { kind: 'critic', lane, agent });
    let said: string;
    try {
      said = await this.cockpit.consult({ id: lane, agent, prompt: await this.criticPrompt(run, writers, round) });
    } catch (error) {
      this.end(run, step, { note: errorMessage(error) });
      this.alive(run);
      throw new Error(`the critic ${agent} could not answer: ${errorMessage(error)}`);
    }
    this.alive(run);

    const verdict = VERDICT.exec(said);
    if (verdict === null) {
      this.end(run, step, { output: said, note: 'no verdict in the expected format: this is what it said' });
      return undefined;
    }
    const pass = verdict[1]?.toLowerCase() === 'pass';
    const spent = !pass && round >= run.maxRounds;
    this.end(run, step, { ok: pass, output: said, note: spent ? `still asks for changes after ${round} rounds: yours to judge` : undefined });
    if (pass || spent) return undefined;
    const problems = said.slice(verdict.index + verdict[0].length).trim();
    return problems === '' ? said : problems;
  }

  private async criticPrompt(run: RunRecord, writers: Writer[], round: number): Promise<string> {
    const diffs: string[] = [];
    for (const w of writers) {
      const changes = await this.cockpit.review(w.lane);
      diffs.push(`=== lane ${w.lane}: ${w.task.title} ===`, ...(changes.length === 0 ? ['(no changes)'] : changes.map((change) => `${change.status} ${change.path}\n${change.patch}`)));
    }
    return [
      'Role: critic',
      'You review work that coding agents did, each in its own git worktree of this repository. Do not change any file.',
      'The first line of your answer is "VERDICT: pass" or "VERDICT: changes". After "VERDICT: changes", list each problem on its own line as "- <file>: <what is wrong and what to change>", the most serious first. Judge whether the work does the task and is correct, not its style.',
      '',
      'Task:',
      run.prompt,
      '',
      'Plan:',
      ...writers.map((w) => `${w.number}. ${w.task.title} (lane ${w.lane}, agent ${w.agent})`),
      '',
      `Round ${round} of ${run.maxRounds}`,
      '',
      'Changes:',
      clip(diffs.join('\n'), DIFF_CHARS),
    ].join('\n');
  }

  /**
   * Called between steps. Holds the run in `awaiting-budget` while what it has spent has reached its budget, until the person
   * gives it more; fails it when its budget cannot be kept because some of what it spent is not counted.
   */
  private async withinBudget(run: RunRecord): Promise<void> {
    for (;;) {
      this.alive(run);
      const max = run.maxUsd;
      if (max === undefined) return;
      const { usd, uncounted } = this.cost(run);
      if (uncounted.length > 0) throw new Error(`the budget of ${dollars(max)} cannot be kept: ${uncounted.map((left) => `${left.agent} ${WHY_UNCOUNTED[left.why]}`).join(', ')}`);
      if (usd < max) return;
      const answer = new Promise<number | 'stop'>((resolve) => {
        run.extension = resolve; // set before anyone is told, since a listener may answer at once
      });
      this.update(run, { state: 'awaiting-budget' });
      const more = await answer;
      if (more === 'stop') throw new Stopped();
      this.update(run, { maxUsd: more });
    }
  }

  /** Marks the run as stopped for good. A plan or a budget that is awaited is refused. */
  private halt(run: RunRecord): void {
    run.aborted = true;
    const approve = run.approval;
    run.approval = undefined;
    approve?.('reject');
    const extend = run.extension;
    run.extension = undefined;
    extend?.('stop');
  }

  /** What the lanes of the run spent. The lanes of a planner and a critic are rejected by now but stay in the cockpit's list, with their cost. */
  private cost(run: RunRecord): CostView {
    return sumCosts(this.cockpit.lanes().flatMap((lane) => (run.lanes.has(lane.id) && lane.cost !== undefined ? [lane.cost] : [])));
  }

  /** Rejects the lane if its agent is working: the one that is starting is waited for first. */
  private async stop(laneId: string): Promise<void> {
    let lane = this.cockpit.lanes().find((l) => l.id === laneId);
    if (lane?.state === 'starting') lane = await this.leaveStarting(laneId);
    if (lane !== undefined && WORKING.includes(lane.state)) await this.cockpit.reject(laneId);
  }

  private leaveStarting(laneId: string): Promise<LaneView> {
    return new Promise((resolve) => {
      const off = this.cockpit.onChange((view) => {
        if (view.id !== laneId || view.state === 'starting') return;
        off();
        resolve(view);
      });
    });
  }

  private alive(run: RunRecord): void {
    if (run.aborted) throw new Stopped('the run was stopped');
  }

  private agentFor(run: RunRecord, role: Role): string {
    const agent = run.roles.roles[role];
    if (agent === undefined) throw new Error(`the run has no ${role}`);
    return agent;
  }

  private lane(laneId: string): LaneView {
    const lane = this.cockpit.lanes().find((l) => l.id === laneId);
    if (lane === undefined) throw new Error(`no such lane: ${laneId}`);
    return lane;
  }

  private run(runId: string): RunRecord {
    const run = this.records.get(runId);
    if (run === undefined) throw new Error(`no such run: ${runId}`);
    return run;
  }

  private begin(run: RunRecord, step: Pick<RunStep, 'kind' | 'lane' | 'agent'>): RunStep {
    const started: RunStep = { ...step, startedAt: Date.now() };
    run.steps.push(started);
    this.emit(run);
    return started;
  }

  private end(run: RunRecord, step: RunStep, result: Pick<RunStep, 'ok' | 'note' | 'output'> = {}): void {
    Object.assign(step, result, { endedAt: Date.now() });
    this.emit(run);
  }

  private update(run: RunRecord, patch: Partial<Pick<RunRecord, 'state' | 'plan' | 'round' | 'error' | 'maxUsd'>>): void {
    Object.assign(run, patch);
    if (patch.state !== undefined && !ACTIVE_RUN_STATES.includes(patch.state)) run.endedAt = Date.now();
    this.emit(run);
  }

  private view(run: RunRecord): RunView {
    return {
      id: run.id,
      prompt: run.prompt,
      preset: run.preset,
      roles: { ...run.roles, roles: { ...run.roles.roles }, reasons: { ...run.roles.reasons } },
      state: run.state,
      plan: run.plan?.map((task) => ({ ...task, claims: [...task.claims] })),
      steps: run.steps.map((step) => ({ ...step })),
      round: run.round,
      maxRounds: run.maxRounds,
      maxUsd: run.maxUsd,
      cost: this.cost(run),
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      error: run.error,
    };
  }

  private emit(run: RunRecord): void {
    const view = this.view(run);
    for (const listener of [...this.listeners]) {
      try {
        listener(view);
      } catch (error) {
        queueMicrotask(() => {
          throw error; // a broken listener must not corrupt a run, and must not go unnoticed
        });
      }
    }
  }
}

export function createRunEngine(cockpit: Cockpit): RunEngine {
  return new Engine(cockpit);
}
