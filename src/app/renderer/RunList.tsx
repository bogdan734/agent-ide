import type { RunView } from '../shared/ipc';
import { StateBadge } from './StateBadge';

const firstLine = (text: string): string => text.split('\n').find((line) => line.trim() !== '') ?? '';

export function RunList(p: { runs: RunView[]; selected?: string; onSelect(id: string): void; onStart(): void }) {
  return (
    <nav className="lane-list run-list" aria-label="Runs">
      <button type="button" className="primary" onClick={p.onStart}>
        New run
      </button>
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
                <span className="lane-top">
                  <strong>{run.id}</strong>
                  <StateBadge state={run.state} />
                </span>
                <span className="lane-agent">
                  {run.preset}: {firstLine(run.prompt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}
