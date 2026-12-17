import type { RunView } from '../shared/ipc';
import { MOD } from './shortcuts';
import { StateBadge } from './StateBadge';

const firstLine = (text: string): string => text.split('\n').find((line) => line.trim() !== '') ?? '';

export function RunList(p: { runs: RunView[]; selected?: string; onSelect(id: string): void; onStart(): void }) {
  return (
    <nav className="side-section" aria-label="Runs">
      <button type="button" className="side-action" aria-keyshortcuts="Meta+Shift+N" onClick={p.onStart}>
        New run <kbd aria-hidden="true">⇧{MOD}N</kbd>
      </button>
      <h3>Runs</h3>
      {p.runs.length === 0 ? (
        <p className="empty">No runs yet.</p>
      ) : (
        <ul>
          {p.runs.map((run) => (
            <li key={run.id}>
              <button
                type="button"
                className="lane"
                aria-current={run.id === p.selected ? 'true' : undefined}
                onClick={() => p.onSelect(run.id)}
              >
                <span className="dot" data-state={run.state} aria-hidden="true" />
                <span className="row-text">
                  <strong>{run.id}</strong>
                  <span className="lane-agent">
                    {run.preset}: {firstLine(run.prompt)}
                  </span>
                </span>
                <StateBadge state={run.state} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}
