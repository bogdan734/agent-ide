import type { LaneView } from '../shared/ipc';
import { StateBadge } from './StateBadge';

/** One sentence per lane this one overlaps with; the cockpit lists only the overlaps that involve the lane. */
function overlapNotes(lane: LaneView): string[] {
  return lane.overlaps.map(
    (overlap) => `overlaps with ${overlap.a === lane.id ? overlap.b : overlap.a} on ${overlap.paths.join(', ')}`,
  );
}

export function LaneList(p: { lanes: LaneView[]; selected?: string; onSelect(id: string): void; onStart(): void }) {
  return (
    <nav className="lane-list" aria-label="Lanes">
      <button type="button" className="primary" onClick={p.onStart}>
        New lane
      </button>
      {p.lanes.length === 0 ? (
        <p className="empty">No lanes yet.</p>
      ) : (
        <ul>
          {p.lanes.map((lane) => (
            <li key={lane.id}>
              <button
                type="button"
                className="lane"
                aria-current={lane.id === p.selected ? 'true' : undefined}
                onClick={() => p.onSelect(lane.id)}
              >
                <span className="lane-top">
                  <strong>{lane.id}</strong>
                  <StateBadge state={lane.state} />
                </span>
                <span className="lane-agent">{lane.agent}</span>
                {overlapNotes(lane).map((note) => (
                  <span key={note} className="warn">
                    ⚠ {note}
                  </span>
                ))}
              </button>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}
