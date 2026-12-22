// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunView } from '../shared/ipc';
import { laneNews, runNews, tell } from './attention';
import { lane } from './lane-fixture';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const run = (patch: Partial<RunView> = {}) => ({ id: 'r1', prompt: 'task of r1', state: 'writing', steps: [], ...patch }) as RunView;

describe('laneNews', () => {
  const running = lane('a1', { state: 'running' });

  it.each([
    ['review', 'task of a1 is ready to review'],
    ['gate-ok', 'task of a1 passed the check'],
    ['gate-failed', 'task of a1 failed the check'],
    ['failed', 'task of a1 failed'],
  ] as const)('says when a lane turns %s', (state, words) => {
    expect(laneNews(running, lane('a1', { state }), false)).toBe(words);
  });

  it('says when an agent asks for permission or has a question, once for each', () => {
    const asking = lane('a1', { state: 'awaiting-permission', pendingPermission: { type: 'permission', requestId: 'p1', title: 'run it', options: [] } });
    expect(laneNews(running, asking, false)).toBe('task of a1 asks for permission');
    expect(laneNews(asking, asking, false)).toBeUndefined();
    const questioning = lane('a1', { state: 'awaiting-answer', pendingQuestion: { type: 'question', requestId: 'q1', title: 'which?', fields: [] } });
    expect(laneNews(running, questioning, false)).toBe('task of a1 has a question');
    expect(laneNews(running, asking, true)).toBe('task of a1 asks for permission'); // a run's lane waits for a person too
  });

  it('says nothing about a lane seen for the first time, unchanged, being read, part of a run, or reviewed again', () => {
    expect(laneNews(undefined, lane('a1', { state: 'review' }), false)).toBeUndefined();
    expect(laneNews(running, running, false)).toBeUndefined();
    expect(laneNews(running, lane('a1', { state: 'review', readOnly: true }), false)).toBeUndefined();
    expect(laneNews(running, lane('a1', { state: 'review' }), true)).toBeUndefined();
    expect(laneNews(lane('a1', { state: 'gating' }), lane('a1', { state: 'review' }), false)).toBeUndefined();
    expect(laneNews(running, lane('a1', { state: 'merged' }), false)).toBeUndefined();
  });
});

describe('runNews', () => {
  it.each([
    ['awaiting-plan', 'task of r1: the plan waits for you'],
    ['awaiting-budget', 'task of r1 waits: the budget is spent'],
    ['review', 'task of r1 is ready to review'],
    ['failed', 'task of r1 failed'],
  ] as const)('says when a run turns %s', (state, words) => {
    expect(runNews(run(), run({ state }))).toBe(words);
    expect(runNews(run({ state }), run({ state }))).toBeUndefined();
  });

  it('says nothing while a run is working or was stopped by the person', () => {
    expect(runNews(run(), run({ state: 'gating' }))).toBeUndefined();
    expect(runNews(run(), run({ state: 'aborted' }))).toBeUndefined();
  });
});

describe('tell', () => {
  it('notifies only while the person looks elsewhere, and a click brings them there', () => {
    const made: { body?: string; onclick?: () => void }[] = [];
    vi.stubGlobal(
      'Notification',
      class {
        body?: string;
        onclick?: () => void;
        constructor(_title: string, options: { body?: string }) {
          this.body = options.body;
          made.push(this);
        }
      },
    );
    const open = vi.fn();
    vi.spyOn(window, 'focus').mockImplementation(() => {});
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    tell('task of a1 failed', open);
    expect(made).toEqual([]);
    focused.mockReturnValue(false);
    tell(undefined, open);
    tell('task of a1 failed', open);
    expect(made.map((note) => note.body)).toEqual(['task of a1 failed']);
    made[0]?.onclick?.();
    expect(open).toHaveBeenCalledOnce();
  });
});
