// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LaneView, QueuedMessage, RunStep } from '../shared/ipc';
import { at, lane, run } from './lane-fixture';
import { RunPanel } from './RunPanel';

afterEach(cleanup);

const handlers = () => ({
  onApprove: vi.fn(),
  onReject: vi.fn(),
  onAbort: vi.fn(),
  onContinue: vi.fn(),
  onOpenLane: vi.fn(),
  onSend: vi.fn(),
  onApply: vi.fn(),
  onUnqueue: vi.fn(),
  writers: [] as LaneView[],
  queued: [] as QueuedMessage[],
});
const step = (patch: Partial<RunStep>): RunStep => ({ kind: 'write', lane: 'r1-1', agent: 'weak', startedAt: 1000, endedAt: 3500, ok: true, ...patch });

describe('RunPanel', () => {
  it('shows the run: its task, who does what, its round and the steps with what came of each', () => {
    const view = run('r1', {
      preset: 'careful',
      state: 'reviewing',
      round: 2,
      roles: { roles: { planner: 'strong', writer: 'weak', critic: 'strong' }, reasons: {} },
      plan: [{ title: 'parser', claims: ['src/parse.ts'], prompt: 'write it' }],
      steps: [
        step({ kind: 'plan', lane: 'r1-plan', agent: 'strong', output: 'the plan json' }),
        step({ kind: 'write' }),
        step({ kind: 'gate', lane: 'r1-1', agent: undefined, ok: false, note: 'exit code 1', output: 'FAIL src/parse.test.ts' }),
        step({ kind: 'critic', lane: 'r1-crit1', agent: 'strong', ok: undefined, endedAt: undefined }),
      ],
    });
    render(<RunPanel run={view} {...handlers()} />);

    expect(screen.getByText('task of r1')).toBeTruthy();
    expect(screen.getByText('planner: strong · writer: weak · critic: strong')).toBeTruthy();
    expect(screen.getByText('careful, round 2 of 3')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Approved plan' }).textContent).toContain('parser touches src/parse.ts');
    const rows = within(screen.getByRole('list', { name: 'Steps' })).getAllByRole('listitem');
    expect(at(rows, 0).textContent).toContain('planned');
    expect(at(rows, 1).textContent).toContain('done');
    expect(at(rows, 2).textContent).toMatch(/failed.*2\.5 s.*exit code 1/);
    expect(at(rows, 3).textContent).toContain('running');
    // what a step said is there to open
    expect(within(at(rows, 2)).getByText('FAIL src/parse.test.ts')).toBeTruthy();
    expect(within(at(rows, 0)).getByText('the plan json')).toBeTruthy();
  });

  it('says what a critic that asked for changes or gave no verdict did', () => {
    const view = run('r1', { steps: [step({ kind: 'critic', ok: false }), step({ kind: 'critic', ok: undefined })] });
    render(<RunPanel run={view} {...handlers()} />);
    const rows = screen.getAllByRole('listitem');
    expect(at(rows, 0).textContent).toContain('asked for changes');
    expect(at(rows, 1).textContent).toContain('no verdict');
  });

  it('opens the lane of a write or a gate step, and offers none for a planner that is gone', () => {
    const h = handlers();
    render(<RunPanel run={run('r1', { steps: [step({ kind: 'plan', lane: 'r1-plan' }), step({ kind: 'write', lane: 'r1-2' })] })} {...h} />);
    expect(screen.queryByRole('button', { name: /r1-plan/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open lane r1-2' }));
    expect(h.onOpenLane).toHaveBeenCalledExactlyOnceWith('r1-2');
  });

  it('asks for the plan while the run waits for it, and passes on the person\'s answer', () => {
    const h = handlers();
    const plan = [{ title: 'parser', claims: [], prompt: 'write it' }];
    render(<RunPanel run={run('r1', { state: 'awaiting-plan', preset: 'careful', plan })} {...h} />);

    expect(screen.queryByRole('list', { name: 'Approved plan' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Approve plan' }));
    expect(h.onApprove).toHaveBeenCalledExactlyOnceWith(plan);
    fireEvent.click(screen.getByRole('button', { name: 'Reject plan' }));
    expect(h.onReject).toHaveBeenCalledOnce();
  });

  it('shows why a run failed', () => {
    render(<RunPanel run={run('r1', { state: 'failed', error: 'the gate is still red in lane r1-1 after 3 rounds' })} {...handlers()} />);
    expect(screen.getByRole('alert').textContent).toBe('the gate is still red in lane r1-1 after 3 rounds');
  });

  it('aborts only after a second click, while the run is going, and offers nothing once it is over', () => {
    const h = handlers();
    const { rerender } = render(<RunPanel run={run('r1', { state: 'writing' })} {...h} />);
    fireEvent.click(screen.getByRole('button', { name: 'Abort run' }));
    expect(h.onAbort).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep going' }));
    fireEvent.click(screen.getByRole('button', { name: 'Abort run' }));
    fireEvent.click(screen.getByRole('button', { name: 'Abort' }));
    expect(h.onAbort).toHaveBeenCalledOnce();

    rerender(<RunPanel run={run('r1', { state: 'review' })} {...h} />);
    expect(screen.queryByRole('button', { name: 'Abort run' })).toBeNull();
  });
});

describe('RunPanel cost and time', () => {
  const spent = (usd: number) => ({ usd, tokens: { inputTokens: 1000, outputTokens: 200, cachedReadTokens: 0 }, uncounted: [] });

  afterEach(() => vi.useRealTimers());

  it('shows what the run has spent, against its budget, and how long it took once it is over', () => {
    render(<RunPanel run={run('r1', { state: 'review', cost: spent(0.5), maxUsd: 2, startedAt: 1000, endedAt: 126_000 })} {...handlers()} />);
    expect(screen.getByText('$0.50')).toBeTruthy();
    expect(screen.getByText('Budget $2.00')).toBeTruthy();
    expect(screen.getByText('took 2 min 5 s')).toBeTruthy();
  });

  it('shows no budget when the run has none', () => {
    render(<RunPanel run={run('r1', { state: 'review', cost: spent(0.5), startedAt: 0, endedAt: 4000 })} {...handlers()} />);
    expect(screen.queryByText(/Budget/)).toBeNull();
    expect(screen.getByText('took 4 s')).toBeTruthy();
  });

  it('counts the time of a run that is going, second by second', () => {
    vi.useFakeTimers({ now: 10_000, toFake: ['Date', 'setInterval', 'clearInterval'] });
    render(<RunPanel run={run('r1', { state: 'writing', startedAt: 5000 })} {...handlers()} />);
    expect(screen.getByText('running for 5 s')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(3000));
    expect(screen.getByText('running for 8 s')).toBeTruthy();
  });

  it('waits for the person when the budget is reached: says so, offers a bigger one and passes on the choice', () => {
    const h = handlers();
    render(<RunPanel run={run('r1', { state: 'awaiting-budget', cost: spent(0.2), maxUsd: 0.15 })} {...h} />);
    expect(screen.getByText('The run has spent $0.20 of its $0.15 budget and waits for you.')).toBeTruthy();

    const input = screen.getByLabelText('New budget in dollars') as HTMLInputElement;
    expect(input.value).toBe('0.3'); // twice the old one, to start from
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(h.onContinue).toHaveBeenCalledExactlyOnceWith(0.3);

    fireEvent.change(input, { target: { value: '0.1' } });
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true); // not above what was spent
    fireEvent.change(input, { target: { value: '' } });
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('can still be aborted while it waits for a budget, and asks for none otherwise', () => {
    const h = handlers();
    const { rerender } = render(<RunPanel run={run('r1', { state: 'awaiting-budget', cost: spent(0.2), maxUsd: 0.15 })} {...h} />);
    expect(screen.getByRole('button', { name: 'Abort run' })).toBeTruthy();
    rerender(<RunPanel run={run('r1', { state: 'writing' })} {...h} />);
    expect(screen.queryByLabelText('New budget in dollars')).toBeNull();
  });

  it('takes messages and applies work from the run itself, once the run is done with its lanes', () => {
    const h = handlers();
    const writer = lane('r1-1', { prompt: 'write the parser' });
    const { rerender } = render(<RunPanel run={run('r1', { state: 'writing' })} {...h} writers={[writer]} queued={[{ id: 'm1', text: 'and tests', lane: 'r1-1' }]} />);
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true); // the run works the lane
    expect(screen.queryByLabelText('To')).toBeNull(); // one writer: nothing to choose
    fireEvent.click(screen.getByRole('button', { name: 'Remove “and tests” from the queue' }));
    expect(h.onUnqueue).toHaveBeenCalledExactlyOnceWith('m1');

    rerender(<RunPanel run={run('r1', { state: 'review' })} {...h} writers={[writer]} />);
    fireEvent.click(screen.getByRole('button', { name: 'write the parser' }));
    expect(h.onOpenLane).toHaveBeenCalledExactlyOnceWith('r1-1');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(h.onApply).toHaveBeenCalledExactlyOnceWith('r1-1');
    const box = screen.getByRole('textbox', { name: 'Follow-up' });
    fireEvent.change(box, { target: { value: ' tidy it ' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(h.onSend).toHaveBeenCalledExactlyOnceWith('r1-1', 'tidy it');

    rerender(<RunPanel run={run('r1', { state: 'review' })} {...h} writers={[{ ...writer, applied: true }]} />);
    expect((screen.getByRole('button', { name: 'Applied' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
