import type { LaneState, RunState } from '../shared/ipc';

export function StateBadge({ state }: { state: LaneState | RunState }) {
  return (
    <span className="badge" data-state={state}>
      {state}
    </span>
  );
}
