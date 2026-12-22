import type { LaneView } from '../shared/ipc';
import { MOD } from './shortcuts';
import { StateBadge } from './StateBadge';
import { titleOf } from './title';

/** One sentence per lane this one overlaps with; the cockpit lists only the overlaps that involve the lane. */
function overlapNotes(lane: LaneView): string[] {
  return lane.overlaps.map(
    (overlap) => `overlaps with ${overlap.a === lane.id ? overlap.b : overlap.a} on ${overlap.paths.join(', ')}`,
  );
}

export function LaneList(p: { lanes: LaneView[]; selected?: string; onSelect(id: string): void; onStart(): void }) {
  return (
    <nav className="side-section" aria-label="Lanes">
      <button type="button" className="side-action" aria-keyshortcuts="Meta+N" onClick={p.onStart}>
        New lane <kbd aria-hidden="true">{MOD}N</kbd>
      </button>
      <h3>Lanes</h3>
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
                <span className="dot" data-state={lane.state} aria-hidden="true" />
                <span className="row-text">
                  <strong>{titleOf(lane.prompt, lane.id)}</strong>
                  <span className="lane-agent">
                    {lane.id} · {lane.agent ?? 'by hand'}
                  </span>
                  {overlapNotes(lane).map((note) => (
                    <span key={note} className="warn">
                      ⚠ {note}
                    </span>
                  ))}
                </span>
                <StateBadge state={lane.state} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}
