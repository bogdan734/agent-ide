import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCockpit, type Cockpit, type LaneView } from '../src/core/cockpit';
import type { Role, RoleAssignment } from '../src/core/roles';
import type { RunState, RunView } from '../src/core/run';
import { createRunner, type Runner } from '../src/core/runner';
import { waitForLaneState } from './helpers/cockpit';
import { isolateGit, makeRepo, type TempRepo } from './helpers/repo';

const FAKE_AGENT = new URL('./fixtures/fake-agent.mjs', import.meta.url).pathname;
// Green while every one of these files that exists holds the single line "good". `weak` writes what the prompt says,
// `strong` always writes "good" (see the fake agent's --edit-text).
const GATE = '! grep -L -x good ok.txt x.txt y.txt 2>/dev/null | grep -q .';

let repo: TempRepo;
let runner: Runner;
let cockpit: Cockpit;

beforeEach(() => {
  isolateGit();
  repo = makeRepo();
  repo.write('a.txt', 'one\n');
  repo.commitAll('init');
  runner = createRunner({ kind: 'local', path: repo.dir });
});

afterEach(async () => {
  await cockpit?.close();
  await runner.close();
  repo.remove();
  vi.unstubAllEnvs();
});

/** Extra argv and config keys for a test agent: what it reports and what it is priced at. */
type Extras = { args?: string[]; keys?: string[] };

async function open(extras: Partial<Record<'weak' | 'strong', Extras>> = {}, gate: string = GATE): Promise<void> {
  const args = (base: string[], extra?: Extras): string => `    args: [${[...base, ...(extra?.args ?? [])].map((arg) => JSON.stringify(arg)).join(', ')}]`;
  const keys = (extra?: Extras): string[] => (extra?.keys ?? []).map((key) => `    ${key}`);
  repo.write(
    '.cockpit.yml',
    [
      `gate: ${JSON.stringify(gate)}`,
      'agents:',
      '  weak:',
      '    command: node',
      args([FAKE_AGENT], extras.weak),
      '    tier: fast',
      ...keys(extras.weak),
      '  strong:',
      '    command: node',
      args([FAKE_AGENT, '--edit-text', 'good'], extras.strong),
      '    tier: strong',
      ...keys(extras.strong),
      '  broken:',
      '    command: no-such-agent-binary',
      '    tier: strong',
      '',
    ].join('\n'),
  );
  repo.commitAll('cockpit config');
  cockpit = await createCockpit({ workspace: { kind: 'local', path: repo.dir }, runner });
}

const rolesOf = (roles: Partial<Record<Role, string>>): RoleAssignment => ({ roles, reasons: {} });
const CAREFUL = rolesOf({ planner: 'strong', writer: 'weak', critic: 'strong' });

function run(id = 'r1'): RunView {
  const view = cockpit.runs.runs().find((r) => r.id === id);
  if (view === undefined) throw new Error(`no run ${id}`);
  return view;
}
const lane = (id: string): LaneView => {
  const view = cockpit.lanes().find((l) => l.id === id);
  if (view === undefined) throw new Error(`no lane ${id}`);
  return view;
};
const kinds = (view: RunView) => view.steps.map((step) => step.kind);

function waitForRun(id: string, state: RunState, timeoutMs = 15_000): Promise<RunView> {
  return new Promise((resolve, reject) => {
    const check = (): void => {
      const view = cockpit.runs.runs().find((r) => r.id === id);
      if (view?.state !== state) return;
      off();
      clearTimeout(timer);
      resolve(view);
    };
    const off = cockpit.runs.onChange((changed) => changed.id === id && check());
    const timer = setTimeout(() => {
      off();
      reject(new Error(`run ${id} did not reach ${state}; it is ${cockpit.runs.runs().find((r) => r.id === id)?.state}`));
    }, timeoutMs);
    check();
  });
}

/** The user's prompt as a careful run sees it: the fake planner reads its `plan` line, the fake critic its `verdict` line. */
const prompt = (plan: object | undefined, verdict?: string): string =>
  ['Do the thing.', ...(plan === undefined ? [] : [`plan ${JSON.stringify(plan)}`]), ...(verdict === undefined ? [] : [`verdict ${verdict}`])].join('\n');
const ONE = { tasks: [{ title: 'write ok', claims: ['ok.txt'], prompt: 'edit ok.txt good' }] };

describe('a quick run', () => {
  it('runs one writer lane on the whole prompt, then the gate, and ends in review', async () => {
    await open();
    await cockpit.runs.start({ id: 'r1', prompt: 'edit ok.txt good', preset: 'quick', roles: rolesOf({ writer: 'weak' }) });

    expect(run()).toMatchObject({ state: 'review', round: 1, prompt: 'edit ok.txt good', preset: 'quick' });
    expect(run().steps.map((step) => [step.kind, step.lane])).toEqual([
      ['write', 'r1-1'],
      ['gate', 'r1-1'],
    ]);
    expect(run().steps[1]?.ok).toBe(true);
    expect(lane('r1-1')).toMatchObject({ state: 'gate-ok', agent: 'weak', prompt: 'edit ok.txt good' });
    expect(await cockpit.fileAt('r1-1', 'ok.txt', 'lane')).toBe('good');
  });
});

describe('a careful run', () => {
  it('runs plan, write, gate and critic in order, and waits for the person to approve the plan', async () => {
    await open();
    const finished = cockpit.runs.start({ id: 'r1', prompt: prompt(ONE, 'pass'), preset: 'careful', roles: CAREFUL });
    const waiting = await waitForRun('r1', 'awaiting-plan');
    expect(waiting.plan).toEqual(ONE.tasks);
    expect(cockpit.lanes().filter((l) => !l.readOnly)).toEqual([]); // nothing is written before the approval

    cockpit.runs.approvePlan('r1', waiting.plan ?? []);
    await finished;

    expect(run().state).toBe('review');
    expect(kinds(run())).toEqual(['plan', 'write', 'gate', 'critic']);
    expect(run().steps.map((step) => step.agent)).toEqual(['strong', 'weak', undefined, 'strong']);
    expect(run().steps.at(-1)).toMatchObject({ ok: true, output: expect.stringContaining('VERDICT: pass') });
    expect(lane('r1-1').state).toBe('gate-ok');
    expect(cockpit.lanes().filter((l) => l.readOnly).every((l) => l.state === 'rejected')).toBe(true); // the planner and the critic are gone
  });

  it('gives a task the planner marks large to the strong agent, and a small one to the writer', async () => {
    await open();
    const two = {
      tasks: [
        { title: 'small', claims: ['ok.txt'], prompt: 'edit ok.txt good' },
        { title: 'hard', claims: ['b.txt'], prompt: 'edit b.txt good', size: 'large' },
      ],
    };
    const finished = cockpit.runs.start({ id: 'r1', prompt: prompt(two, 'pass'), preset: 'careful', roles: { ...CAREFUL, largeWriter: 'strong' } });
    const waiting = await waitForRun('r1', 'awaiting-plan');
    expect(waiting.plan?.map((task) => task.size)).toEqual([undefined, 'large']);
    cockpit.runs.approvePlan('r1', waiting.plan ?? []);
    await finished;
    expect(run().steps.filter((step) => step.kind === 'write').map((step) => step.agent)).toEqual(['weak', 'strong']);
  });

  it('runs the tasks in parallel lanes, each with its claims and its own prompt', async () => {
    await open();
    const two = {
      tasks: [
        { title: 'x', claims: ['x.txt'], prompt: 'slow' },
        { title: 'y', claims: ['y.txt'], prompt: 'slow' },
      ],
    };
    const working = new Set<string>();
    let peak = 0;
    cockpit.onChange((view) => {
      if (view.readOnly === true) return;
      if (['starting', 'running'].includes(view.state)) working.add(view.id);
      else working.delete(view.id);
      peak = Math.max(peak, working.size);
    });
    const finished = cockpit.runs.start({ id: 'r1', prompt: prompt(two), preset: 'careful', roles: CAREFUL });
    cockpit.runs.approvePlan('r1', (await waitForRun('r1', 'awaiting-plan')).plan ?? []);
    await finished;

    expect(peak, 'the two lanes never ran at the same time').toBe(2);
    expect(lane('r1-1')).toMatchObject({ claims: ['x.txt'], prompt: 'slow' });
    expect(lane('r1-2')).toMatchObject({ claims: ['y.txt'], prompt: 'slow' });
  });

  it('turns a plan that cannot be read into one task with the whole prompt, and says so', async () => {
    await open();
    const finished = cockpit.runs.start({ id: 'r1', prompt: 'edit ok.txt good', preset: 'careful', roles: CAREFUL });
    const waiting = await waitForRun('r1', 'awaiting-plan');
    expect(waiting.plan).toEqual([{ title: 'the whole prompt', claims: [], prompt: 'edit ok.txt good' }]);
    expect(waiting.steps.find((step) => step.kind === 'plan')?.note).toMatch(/could not be read/);

    cockpit.runs.approvePlan('r1', waiting.plan ?? []);
    await finished;
    expect(lane('r1-1').prompt).toBe('edit ok.txt good');
  });

  it('runs what the person approved, which may differ from what the planner proposed', async () => {
    await open();
    const finished = cockpit.runs.start({ id: 'r1', prompt: prompt(ONE, 'pass'), preset: 'careful', roles: CAREFUL });
    await waitForRun('r1', 'awaiting-plan');
    cockpit.runs.approvePlan('r1', [{ title: 'mine', claims: [], prompt: 'edit x.txt good' }]);
    await finished;
    expect(run().plan).toEqual([{ title: 'mine', claims: [], prompt: 'edit x.txt good' }]);
    expect(lane('r1-1').prompt).toBe('edit x.txt good');
  });

  it('ends as aborted, with no writer lane, when the person rejects the plan', async () => {
    await open();
    const finished = cockpit.runs.start({ id: 'r1', prompt: prompt(ONE, 'pass'), preset: 'careful', roles: CAREFUL });
    await waitForRun('r1', 'awaiting-plan');
    cockpit.runs.approvePlan('r1', 'reject');
    await finished;
    expect(run().state).toBe('aborted');
    expect(cockpit.lanes().filter((l) => !l.readOnly)).toEqual([]);
  });

  it('gives the writers one more round when the critic asks for changes, and ends when the next critic passes', async () => {
    await open();
    const finished = cockpit.runs.start({ id: 'r1', prompt: prompt(ONE, 'changes-first'), preset: 'careful', roles: CAREFUL });
    cockpit.runs.approvePlan('r1', (await waitForRun('r1', 'awaiting-plan')).plan ?? []);
    await finished;

    expect(kinds(run())).toEqual(['plan', 'write', 'gate', 'critic', 'write', 'gate', 'critic']);
    expect(run().steps.filter((step) => step.kind === 'critic').map((step) => step.ok)).toEqual([false, true]);
    expect(run()).toMatchObject({ state: 'review', round: 2 });
    expect(lane('r1-1').state).toBe('gate-ok');
  });

  it('ends in review showing what the critic said, with no second round, when it does not answer in the format', async () => {
    await open();
    const finished = cockpit.runs.start({ id: 'r1', prompt: prompt(ONE), preset: 'careful', roles: CAREFUL }); // no verdict line: the fake critic just says hello
    cockpit.runs.approvePlan('r1', (await waitForRun('r1', 'awaiting-plan')).plan ?? []);
    await finished;

    const critic = run().steps.filter((step) => step.kind === 'critic');
    expect(critic).toHaveLength(1);
    expect(critic[0]).toMatchObject({ output: 'hello world', note: expect.stringMatching(/no verdict/) });
    expect(critic[0]?.ok).toBeUndefined();
    expect(run()).toMatchObject({ state: 'review', round: 1 });
  });

  it('ends in review, saying so, when the critic still asks for changes in the last round', async () => {
    await open();
    const finished = cockpit.runs.start({ id: 'r1', prompt: prompt(ONE, 'changes'), preset: 'careful', roles: CAREFUL, maxRounds: 2 });
    cockpit.runs.approvePlan('r1', (await waitForRun('r1', 'awaiting-plan')).plan ?? []);
    await finished;

    const critic = run().steps.filter((step) => step.kind === 'critic');
    expect(critic.map((step) => step.ok)).toEqual([false, false]);
    expect(critic[1]?.note).toMatch(/still asks for changes after 2 rounds/);
    expect(run()).toMatchObject({ state: 'review', round: 2 });
  });

  it('fails the run, with the reason, when the planner cannot start', async () => {
    await open();
    await cockpit.runs.start({ id: 'r1', prompt: 'x', preset: 'careful', roles: rolesOf({ planner: 'broken', writer: 'weak', critic: 'strong' }) });
    expect(run()).toMatchObject({ state: 'failed', error: expect.stringMatching(/no-such-agent-binary/) });
  });
});

describe('a gate that is red', () => {
  it('sends the writer a second turn, and a writer that fails twice gives way to a stronger agent in a new lane that is told what failed', async () => {
    await open();
    await cockpit.runs.start({ id: 'r1', prompt: 'edit ok.txt bad', preset: 'quick', roles: rolesOf({ writer: 'weak' }) });

    expect(run().state).toBe('review');
    expect(run().steps.filter((step) => step.kind === 'write').map((step) => [step.lane, step.agent])).toEqual([
      ['r1-1', 'weak'],
      ['r1-1', 'weak'],
      ['r1-1b', 'strong'],
    ]);
    expect(run().steps.filter((step) => step.kind === 'gate').map((step) => step.ok)).toEqual([false, false, true]);
    expect(run().round).toBe(3);
    expect(lane('r1-1').state).toBe('gate-failed'); // the lane that gave way stays, for the person to look at
    expect(lane('r1-1b')).toMatchObject({ state: 'gate-ok', agent: 'strong' });
    expect(lane('r1-1b').prompt).toMatch(/^edit ok\.txt bad\n/);
    expect(lane('r1-1b').prompt).toContain('failed the gate');
  });

  it('is capped by maxRounds: a gate that stays red ends the run as failed', async () => {
    await open();
    await cockpit.runs.start({ id: 'r1', prompt: 'edit ok.txt bad', preset: 'quick', roles: rolesOf({ writer: 'weak' }), maxRounds: 2 });

    expect(run()).toMatchObject({ state: 'failed', round: 2 });
    expect(run().error).toMatch(/gate is still red.*r1-1.*2 rounds/);
    expect(cockpit.lanes().map((l) => l.agent)).toEqual(['weak']); // the stronger agent was never called
  });

  it('does not call for a stronger agent when the check cannot even run: it would not change that', async () => {
    await open({}, 'no-such-check-command');
    await cockpit.runs.start({ id: 'r1', prompt: 'edit ok.txt good', preset: 'quick', roles: rolesOf({ writer: 'weak' }) });
    expect(run().state).toBe('failed');
    expect(cockpit.lanes().map((l) => l.agent)).toEqual(['weak']);
  });

  it('is not run for a turn that changed nothing: the agent answered, and there is nothing to check', async () => {
    await open({}, 'exit 1');
    await cockpit.runs.start({ id: 'r1', prompt: 'mode', preset: 'quick', roles: rolesOf({ writer: 'weak' }) });
    expect(run().state).toBe('review');
    expect(kinds(run())).toEqual(['write']);
  });

  it('gives a writer that cannot start to another agent, which takes the task in a new lane', async () => {
    await open();
    await cockpit.runs.start({ id: 'r1', prompt: 'edit ok.txt good', preset: 'quick', roles: rolesOf({ writer: 'broken' }) });
    expect(run().state).toBe('review');
    expect(run().steps.filter((step) => step.kind === 'write').map((step) => [step.lane, step.agent, step.ok])).toEqual([
      ['r1-1', 'broken', false],
      ['r1-1b', 'strong', true],
    ]);
    expect(lane('r1-1b')).toMatchObject({ state: 'gate-ok', agent: 'strong' });
  });

  it('fails the run, naming what each one said, when every agent fails the writer', async () => {
    await open();
    await cockpit.runs.start({ id: 'r1', prompt: 'crash', preset: 'quick', roles: rolesOf({ writer: 'weak' }) });
    expect(run()).toMatchObject({ state: 'failed', error: expect.stringMatching(/weak: .*exit 1.*strong: .*broken: /s) });
  });
});

describe('a writer that asks for permission', () => {
  it('waits for the person, as any lane does, and the run goes on after the answer', async () => {
    await open();
    const finished = cockpit.runs.start({ id: 'r1', prompt: 'ask delete the build folder', preset: 'quick', roles: rolesOf({ writer: 'weak' }) });
    const asking = await waitForLaneState(cockpit, 'r1-1', 'awaiting-permission');
    expect(run().state).toBe('writing');

    cockpit.answerPermission('r1-1', asking.pendingPermission?.requestId ?? '', 'allow');
    await finished;
    expect(run().state).toBe('review');
  });
});

describe('abort', () => {
  it('ends a run that waits for its plan, and a plan answered later is refused', async () => {
    await open();
    const finished = cockpit.runs.start({ id: 'r1', prompt: prompt(ONE, 'pass'), preset: 'careful', roles: CAREFUL });
    await waitForRun('r1', 'awaiting-plan');
    await cockpit.runs.abort('r1');
    await finished;

    expect(run().state).toBe('aborted');
    expect(() => cockpit.runs.approvePlan('r1', [])).toThrow(/not waiting for a plan/);
    expect(cockpit.lanes().filter((l) => !l.readOnly)).toEqual([]);
  });

  it('ends the runs that are going, leaving their lanes, when the cockpit closes', async () => {
    await open();
    const finished = cockpit.runs.start({ id: 'r1', prompt: prompt(ONE, 'pass'), preset: 'careful', roles: CAREFUL });
    await waitForRun('r1', 'awaiting-plan');
    await cockpit.close();
    await finished;
    expect(run().state).toBe('aborted');
  });

  it('stops every lane of the run', async () => {
    await open();
    const finished = cockpit.runs.start({ id: 'r1', prompt: 'slow', preset: 'quick', roles: rolesOf({ writer: 'weak' }) });
    await waitForLaneState(cockpit, 'r1-1', 'running');
    await cockpit.runs.abort('r1');
    await finished;

    expect(run().state).toBe('aborted');
    expect(lane('r1-1').state).toBe('rejected');
  });
});

describe('a run that cannot start', () => {
  const quick = { prompt: 'edit ok.txt good', preset: 'quick' } as const;

  it('is refused with the reason, before anything is created', async () => {
    await open();
    await expect(cockpit.runs.start({ id: 'r1', ...quick, roles: rolesOf({}) })).rejects.toThrow(/quick needs a writer/);
    await expect(cockpit.runs.start({ id: 'r1', ...quick, roles: rolesOf({ writer: 'nobody' }) })).rejects.toThrow(/unknown agent "nobody"/);
    await expect(cockpit.runs.start({ id: 'Bad Id', ...quick, roles: rolesOf({ writer: 'weak' }) })).rejects.toThrow(/invalid run id/);
    await expect(cockpit.runs.start({ id: 'r1', prompt: 'x', preset: 'careful', roles: rolesOf({ writer: 'weak' }) })).rejects.toThrow(/careful needs a planner/);
    await expect(cockpit.runs.start({ id: 'r1', ...quick, roles: rolesOf({ writer: 'weak' }), maxRounds: 0 })).rejects.toThrow(/maxRounds/);
    await expect(cockpit.runs.start({ id: 'r1', prompt: '  \n', preset: 'quick', roles: rolesOf({ writer: 'weak' }) })).rejects.toThrow(/needs a prompt/);
    expect(cockpit.runs.runs()).toEqual([]);
    expect(cockpit.lanes()).toEqual([]);
  });

  it('is refused when the id is taken', async () => {
    await open();
    await cockpit.runs.start({ id: 'r1', ...quick, roles: rolesOf({ writer: 'weak' }) });
    await expect(cockpit.runs.start({ id: 'r1', ...quick, roles: rolesOf({ writer: 'weak' }) })).rejects.toThrow(/run r1 already exists/);
  });
});

describe('approvePlan', () => {
  it('refuses a run that is not waiting for a plan, and tasks that make no sense', async () => {
    await open();
    expect(() => cockpit.runs.approvePlan('nope', [])).toThrow(/no such run/);
    await cockpit.runs.start({ id: 'q1', prompt: 'edit ok.txt good', preset: 'quick', roles: rolesOf({ writer: 'weak' }) });
    expect(() => cockpit.runs.approvePlan('q1', [])).toThrow(/not waiting for a plan/);

    const finished = cockpit.runs.start({ id: 'r1', prompt: prompt(ONE, 'pass'), preset: 'careful', roles: CAREFUL });
    const waiting = await waitForRun('r1', 'awaiting-plan');
    expect(() => cockpit.runs.approvePlan('r1', [])).toThrow(/at least one task/);
    expect(() => cockpit.runs.approvePlan('r1', [{ title: ' ', claims: [], prompt: 'x' }])).toThrow(/title/);
    expect(() => cockpit.runs.approvePlan('r1', [{ title: 't', claims: [], prompt: '' }])).toThrow(/prompt/);
    expect(() => cockpit.runs.approvePlan('r1', [{ title: 't', claims: [1 as unknown as string], prompt: 'x' }])).toThrow(/claims/);
    expect(run().state).toBe('awaiting-plan'); // a bad plan changes nothing

    cockpit.runs.approvePlan('r1', waiting.plan ?? []);
    await finished;
  });
});

describe('what a run costs', () => {
  const TEN_CENTS: Extras = { args: ['--usage', '100000,0'], keys: ['price: { input: 1, output: 1 }'] }; // every turn: 100 000 tokens at 1 dollar per million
  const BOTH = { weak: TEN_CENTS, strong: TEN_CENTS };
  const quick = (maxUsd?: number, text = 'edit ok.txt bad') => ({ id: 'r1', prompt: text, preset: 'quick' as const, roles: rolesOf({ writer: 'weak' }), maxUsd });

  it('adds up every lane of the run, the planner and the critic included, and says when it began and ended', async () => {
    await open(BOTH);
    const finished = cockpit.runs.start({ id: 'r1', prompt: prompt(ONE, 'pass'), preset: 'careful', roles: CAREFUL });
    const waiting = await waitForRun('r1', 'awaiting-plan');
    expect(waiting.cost.usd).toBeCloseTo(0.1, 10); // the planner
    expect(waiting.endedAt).toBeUndefined();

    cockpit.runs.approvePlan('r1', waiting.plan ?? []);
    await finished;
    expect(run().cost.usd).toBeCloseTo(0.3, 10); // planner, writer, critic
    expect(run().cost.tokens).toEqual({ inputTokens: 300_000, outputTokens: 0, cachedReadTokens: 0 });
    expect(run().cost.uncounted).toEqual([]);
    expect(run().startedAt).toBeLessThanOrEqual(run().endedAt ?? -1);
  });

  it('shows the tokens of an agent that has no price, and says its money is not counted', async () => {
    await open({ weak: { args: ['--usage', '100000,0'] } });
    await cockpit.runs.start(quick(undefined, 'edit ok.txt good'));
    expect(run().cost).toEqual({ usd: 0, tokens: { inputTokens: 100_000, outputTokens: 0, cachedReadTokens: 0 }, uncounted: [{ agent: 'weak', why: 'unpriced' }] });
  });

  it('refuses a budget for an agent that has no price, before anything is created', async () => {
    await open();
    await expect(cockpit.runs.start(quick(1))).rejects.toThrow(/agent "weak" has no price, so a budget cannot be kept for it/);
    expect(cockpit.runs.runs()).toEqual([]);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('refuses a budget of %s', async (maxUsd) => {
    await open(BOTH);
    await expect(cockpit.runs.start(quick(maxUsd))).rejects.toThrow(/maxUsd must be a number of dollars above zero/);
  });

  it('pauses before the round that would start above the budget, and goes on when given more', async () => {
    await open(BOTH);
    const finished = cockpit.runs.start(quick(0.15));
    const paused = await waitForRun('r1', 'awaiting-budget');
    expect(paused.cost.usd).toBeCloseTo(0.2, 10);
    expect(paused).toMatchObject({ maxUsd: 0.15, round: 2 }); // round 3 has not begun
    expect(paused.steps.filter((step) => step.kind === 'write')).toHaveLength(2);
    expect(() => cockpit.runs.continue('r1', 0.2)).toThrow(/above what the run has spent so far \(\$0\.20\)/);
    expect(run().state).toBe('awaiting-budget'); // still waiting for a budget that fits

    cockpit.runs.continue('r1', 1);
    await finished;
    expect(run()).toMatchObject({ state: 'review', maxUsd: 1 });
    expect(run().steps.filter((step) => step.kind === 'write').map((step) => step.lane)).toEqual(['r1-1', 'r1-1', 'r1-1b']);
    expect(run().cost.usd).toBeCloseTo(0.3, 10);
  });

  it('counts the planner: a budget the plan used up pauses the run before any writer starts', async () => {
    await open(BOTH);
    const finished = cockpit.runs.start({ id: 'r1', prompt: prompt(ONE, 'pass'), preset: 'careful', roles: CAREFUL, maxUsd: 0.05 });
    cockpit.runs.approvePlan('r1', (await waitForRun('r1', 'awaiting-plan')).plan ?? []);
    const paused = await waitForRun('r1', 'awaiting-budget');
    expect(kinds(paused)).toEqual(['plan']);

    cockpit.runs.continue('r1', 1);
    await finished;
    expect(run().state).toBe('review');
  });

  it('pauses before the critic too, which is a turn that costs', async () => {
    await open(BOTH);
    const finished = cockpit.runs.start({ id: 'r1', prompt: prompt(ONE, 'pass'), preset: 'careful', roles: CAREFUL, maxUsd: 0.15 });
    cockpit.runs.approvePlan('r1', (await waitForRun('r1', 'awaiting-plan')).plan ?? []);
    const paused = await waitForRun('r1', 'awaiting-budget');
    expect(kinds(paused)).toEqual(['plan', 'write', 'gate']);

    cockpit.runs.continue('r1', 1);
    await finished;
    expect(kinds(run())).toEqual(['plan', 'write', 'gate', 'critic']);
  });

  it('fails the run, saying why, when the budget cannot be kept because an agent does not report its tokens', async () => {
    await open({ weak: { keys: ['price: { input: 1, output: 1 }'] } });
    await cockpit.runs.start(quick(5));
    expect(run().state).toBe('failed');
    expect(run().error).toMatch(/the budget of \$5\.00 cannot be kept: weak did not report its tokens/);
  });

  it('can be stopped while it waits for a budget', async () => {
    await open(BOTH);
    const finished = cockpit.runs.start(quick(0.15));
    await waitForRun('r1', 'awaiting-budget');
    await cockpit.runs.abort('r1');
    await finished;
    expect(run().state).toBe('aborted');
    expect(run().endedAt).toBeDefined();
  });

  it('continue refuses a run that is not waiting for a budget', async () => {
    await open(BOTH);
    expect(() => cockpit.runs.continue('nobody', 1)).toThrow(/no such run: nobody/);
    await cockpit.runs.start(quick(undefined, 'edit ok.txt good'));
    expect(() => cockpit.runs.continue('r1', 5)).toThrow(/not waiting for a budget \(it is review\)/);
  });
});
