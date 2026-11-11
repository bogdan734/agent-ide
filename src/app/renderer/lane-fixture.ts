import type { LaneView } from '../shared/ipc';

/** A lane view for the page's tests: in review, nothing claimed, nothing logged. */
export function lane(id: string, patch: Partial<LaneView> = {}): LaneView {
  return { id, agent: 'fake', prompt: `task of ${id}`, state: 'review', branch: `cockpit/${id}`, claims: [], overlaps: [], log: [], ...patch };
}

/** The item at `index`, or an error that says so: for tests that pick one of several rendered elements. */
export function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}, there are ${items.length}`);
  return item;
}
