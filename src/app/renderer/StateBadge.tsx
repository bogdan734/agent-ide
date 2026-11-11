import type { LaneState } from '../shared/ipc';

export function StateBadge({ state }: { state: LaneState }) {
  return (
    <span className="badge" data-state={state}>
      {state}
    </span>
  );
}
