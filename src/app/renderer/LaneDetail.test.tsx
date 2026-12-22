// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LaneDetail } from './LaneDetail';
import { lane } from './lane-fixture';
import type { LaneState } from '../shared/ipc';

afterEach(cleanup);

const STATES: LaneState[] = [
  'starting',
  'running',
  'awaiting-permission',
  'awaiting-answer',
  'review',
  'gating',
  'gate-ok',
  'gate-failed',
  'merged',
  'rejected',
  'failed',
];

function handlers() {
  return { onPrompt: vi.fn(), onSummarize: vi.fn(async () => ''), onGate: vi.fn(), onApply: vi.fn(), onMerge: vi.fn(), onReject: vi.fn(), onUnqueue: vi.fn() };
}

/** The states in which `control` is enabled: each state is rendered on its own. */
function enabledIn(control: () => HTMLElement): LaneState[] {
  return STATES.filter((state) => {
    const { unmount } = render(<LaneDetail lane={lane('a1', { state })} {...handlers()} />);
    const enabled = !(control() as HTMLButtonElement).disabled;
    unmount();
    return enabled;
  });
}

describe('LaneDetail', () => {
  it('names the chat by its task, keeps Apply in sight and the rest under More', () => {
    render(<LaneDetail lane={lane('a1', { prompt: '\nadd a readme\nwith a licence' })} {...handlers()} />);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('add a readme');
    const menu = screen.getByRole('button', { name: 'More actions' }).nextElementSibling;
    expect(screen.getByRole('button', { name: 'Run gate' }).closest('[popover]')).toBe(menu);
    expect(screen.getByRole('button', { name: 'Apply' }).closest('[popover]')).toBeNull();
  });

  it('LaneDetail disables Merge until the state is gate-ok', () => {
    expect(enabledIn(() => screen.getByRole('button', { name: 'Merge' }))).toEqual(['gate-ok']);

    const h = handlers();
    render(<LaneDetail lane={lane('a1', { state: 'gate-ok' })} {...h} />);
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    expect(h.onMerge).toHaveBeenCalledOnce();
  });

  it('LaneDetail enables the other controls only where the cockpit accepts them, none while a permission or a question is pending', () => {
    const idle: LaneState[] = ['review', 'gate-ok', 'gate-failed'];
    expect(enabledIn(() => screen.getByRole('button', { name: 'Run gate' }))).toEqual(idle);
    expect(enabledIn(() => screen.getByRole('button', { name: 'Discard work' }))).toEqual(['running', ...idle, 'failed']);
    // the box takes text while the chat lives: what is sent while it works waits in the queue
    const typing = STATES.filter((state) => {
      const { unmount } = render(<LaneDetail lane={lane('a1', { state })} {...handlers()} />);
      const enabled = !(screen.getByRole('textbox', { name: 'Follow-up' }) as HTMLTextAreaElement).disabled;
      unmount();
      return enabled;
    });
    expect(typing).toEqual(STATES.filter((state) => !['merged', 'rejected', 'failed'].includes(state)));
  });

  it('applies the chat with one button, and says when it has been applied', () => {
    expect(enabledIn(() => screen.getByRole('button', { name: 'Apply' }))).toEqual(['review', 'gate-ok', 'gate-failed']);
    const h = handlers();
    const { rerender } = render(<LaneDetail lane={lane('a1')} {...h} />);
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(h.onApply).toHaveBeenCalledOnce();

    rerender(<LaneDetail lane={lane('a1', { busy: true })} {...h} />);
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<LaneDetail lane={lane('a1', { applied: true })} {...h} />);
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('✓ applied')).toBeTruthy();
  });

  it('shows what waits for the chat, with why it cannot be sent, and takes it out', () => {
    const h = handlers();
    render(<LaneDetail lane={lane('a1', { state: 'running' })} {...h} queued={[{ id: 'm1', text: 'then the tests', lane: 'a1' }, { id: 'm2', text: 'and docs', lane: 'a1', error: 'no such agent' }]} />);
    expect(screen.getByText('then the tests')).toBeTruthy();
    expect(screen.getByText('no such agent')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Remove “then the tests” from the queue' }));
    expect(h.onUnqueue).toHaveBeenCalledExactlyOnceWith('m1');
  });

  it('LaneDetail sends the follow-up prompt and clears the box', () => {
    const h = handlers();
    render(<LaneDetail lane={lane('a1')} {...h} />);
    const box = screen.getByRole('textbox', { name: 'Follow-up' }) as HTMLTextAreaElement;
    const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true); // nothing typed

    fireEvent.change(box, { target: { value: 'now add tests' } });
    fireEvent.click(send);
    expect(h.onPrompt).toHaveBeenCalledExactlyOnceWith('now add tests');
    expect(box.value).toBe('');
  });

  it('LaneDetail asks twice before it rejects the lane', () => {
    const h = handlers();
    render(<LaneDetail lane={lane('a1')} {...h} />);
    fireEvent.click(screen.getByRole('button', { name: 'Discard work' }));
    expect(h.onReject).not.toHaveBeenCalled();
    expect(screen.getByText(/its work is lost/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(screen.queryByText(/its work is lost/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Discard work' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(h.onReject).toHaveBeenCalledOnce();
  });

  it('LaneDetail shows the transcript, the gate result and why a merge was refused', () => {
    const view = lane('a1', {
      state: 'review',
      error: 'the base branch moved; try again',
      gate: { ok: false, code: 1, durationMs: 12, tail: 'FAIL src/x.test.ts' },
      conflicts: ['src/x.ts', 'a.txt'],
      log: [
        { type: 'message', kind: 'agent', text: 'I changed x' },
        { type: 'message', kind: 'thought', text: 'maybe a helper' },
        { type: 'tool', id: 't1', title: 'edit src/x.ts', status: 'done' },
        { type: 'done', stopReason: 'end_turn' },
      ],
    });
    render(<LaneDetail lane={view} {...handlers()} />);

    expect(screen.getByText('I changed x')).toBeTruthy();
    expect(screen.getByText('maybe a helper')).toBeTruthy();
    expect(screen.getByText(/edit src\/x\.ts/)).toBeTruthy();
    expect(screen.queryByText(/end_turn/)).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('the base branch moved; try again');
    expect(screen.getByText(/FAIL src\/x\.test\.ts/)).toBeTruthy();
    expect(screen.getByText(/Gate failed/)).toBeTruthy();
    expect(screen.getByText(/conflicts with the base branch in src\/x\.ts, a\.txt/i)).toBeTruthy();
    expect(within(screen.getByRole('log')).getByText('task of a1')).toBeTruthy();
  });

  it('shows what the lane has spent once a turn has ended, and nothing before', () => {
    const { rerender } = render(<LaneDetail lane={lane('a1')} {...handlers()} />);
    expect(screen.queryByText('$0.12')).toBeNull();

    const cost = { usd: 0.1234, tokens: { inputTokens: 1200, outputTokens: 300, cachedReadTokens: 800 }, uncounted: [] };
    rerender(<LaneDetail lane={lane('a1', { cost })} {...handlers()} />);
    expect(screen.getByText('$0.12')).toBeTruthy();
    expect(screen.getByText(/1,200 tokens in, 300 out, 800 cached/)).toBeTruthy();
  });
});

describe('the composer', () => {
  it('sends on Enter and leaves Shift+Enter to the box for a new line', () => {
    const h = handlers();
    render(<LaneDetail lane={lane('a1')} {...h} />);
    const box = screen.getByRole('textbox', { name: 'Follow-up' }) as HTMLTextAreaElement;

    fireEvent.change(box, { target: { value: 'now add tests' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(h.onPrompt).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(h.onPrompt).toHaveBeenCalledExactlyOnceWith('now add tests');
    expect(box.value).toBe('');
  });

  it('sends while the agent works, for the queue to hold, and never a box of only spaces', () => {
    const h = handlers();
    render(<LaneDetail lane={lane('a1', { state: 'running' })} {...h} />);
    const box = screen.getByRole('textbox', { name: 'Follow-up' });
    fireEvent.change(box, { target: { value: '   ' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(h.onPrompt).not.toHaveBeenCalled();

    fireEvent.change(box, { target: { value: 'then add tests' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(h.onPrompt).toHaveBeenCalledExactlyOnceWith('then add tests');
  });
});

describe('the thread', () => {
  it('shows a follow-up as what the person said, apart from what the agent said', () => {
    render(<LaneDetail lane={lane('a1', { log: [{ type: 'message', kind: 'user', text: 'now add tests' }] })} {...handlers()} />);
    expect(screen.getByText('now add tests').className).toBe('user-message');
  });
});
