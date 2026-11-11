import type { LaneView, RunView } from '../shared/ipc';

/** A lane view for the page's tests: in review, nothing claimed, nothing logged. */
export function lane(id: string, patch: Partial<LaneView> = {}): LaneView {
  return { id, agent: 'fake', prompt: `task of ${id}`, state: 'review', branch: `cockpit/${id}`, claims: [], overlaps: [], log: [], ...patch };
}

/** A run view for the page's tests: quick, writing, one writer named fake, nothing done yet. */
export function run(id: string, patch: Partial<RunView> = {}): RunView {
  const cost = { usd: 0, tokens: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0 }, uncounted: [] };
  return { id, prompt: `task of ${id}`, preset: 'quick', roles: { roles: { writer: 'fake' }, reasons: {} }, state: 'writing', steps: [], round: 1, maxRounds: 3, cost, startedAt: 0, ...patch };
}

/** The item at `index`, or an error that says so: for tests that pick one of several rendered elements. */
export function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}, there are ${items.length}`);
  return item;
}
