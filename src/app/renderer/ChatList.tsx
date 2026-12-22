import type { LaneState, LaneView, RunState, RunView } from '../shared/ipc';
import { MOD } from './shortcuts';
import { StateBadge } from './StateBadge';
import { titleOf } from './title';

// work that came out as it should needs no word beside it: its dot says so
const QUIET: (LaneState | RunState)[] = ['review', 'gate-ok', 'merged'];

/** One sentence per chat this one overlaps with; the cockpit lists only the overlaps that involve the lane. */
const overlapNotes = (lane: LaneView, lanes: LaneView[]): string[] =>
  lane.overlaps.map((overlap) => {
    const other = overlap.a === lane.id ? overlap.b : overlap.a;
    return `overlaps with ${titleOf(lanes.find((candidate) => candidate.id === other)?.prompt ?? '', other)} on ${overlap.paths.join(', ')}`;
  });

function Row(p: { title: string; state: LaneState | RunState; current: boolean; warnings?: string[]; onClick(): void }) {
  return (
    <li>
      <button type="button" className="lane" title={p.title} aria-current={p.current ? 'true' : undefined} onClick={p.onClick}>
        <span className="dot" data-state={p.state} aria-hidden="true" />
        <span className="row-text">
          <strong>{p.title}</strong>
          {p.warnings?.map((warning) => (
            <span key={warning} className="warn">
              ⚠ {warning}
            </span>
          ))}
        </span>
        {!QUIET.includes(p.state) && <StateBadge state={p.state} />}
      </button>
    </li>
  );
}

/** Every piece of work as one list of chats, as in GPT or Claude: runs still under way on top, then chats, newest first. */
export function ChatList(p: {
  lanes: LaneView[];
  runs: RunView[];
  selected?: string;
  selectedRun?: string;
  onSelect(lane: string): void;
  onSelectRun(run: string): void;
  onStart(): void;
}) {
  return (
    <nav className="side-section" aria-label="Chats">
      <button type="button" className="side-action" aria-keyshortcuts="Meta+N" onClick={p.onStart}>
        New chat <kbd aria-hidden="true">{MOD}N</kbd>
      </button>
      {p.lanes.length + p.runs.length === 0 ? (
        <p className="empty">No chats yet.</p>
      ) : (
        <ul>
          {p.runs.toReversed().map((run) => (
            <Row key={`run ${run.id}`} title={titleOf(run.prompt, run.id)} state={run.state} current={run.id === p.selectedRun} onClick={() => p.onSelectRun(run.id)} />
          ))}
          {p.lanes.toReversed().map((lane) => (
            <Row key={lane.id} title={titleOf(lane.prompt, lane.id)} state={lane.state} current={lane.id === p.selected} warnings={overlapNotes(lane, p.lanes)} onClick={() => p.onSelect(lane.id)} />
          ))}
        </ul>
      )}
    </nav>
  );
}
