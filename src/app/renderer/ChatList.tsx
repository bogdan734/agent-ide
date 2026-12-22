import { useState } from 'react';
import type { LaneState, LaneView, RunState, RunView } from '../shared/ipc';
import type { SubChat } from './chats';
import { MOD } from './shortcuts';
import { StateBadge } from './StateBadge';
import { titleOf } from './title';
import { t } from '../shared/text';

// work that came out as it should needs no word beside it: its dot says so
const QUIET: (LaneState | RunState)[] = ['review', 'gate-ok', 'merged'];

/** One sentence per chat this one overlaps with; the cockpit lists only the overlaps that involve the lane. */
const overlapNotes = (lane: LaneView, lanes: LaneView[]): string[] =>
  lane.overlaps.map((overlap) => {
    const other = overlap.a === lane.id ? overlap.b : overlap.a;
    return t('overlaps with {name} on {paths}', { name: titleOf(lanes.find((candidate) => candidate.id === other)?.prompt ?? '', other), paths: overlap.paths.join(', ') });
  });

/** A chat in the list, with its sub-chats folded away under an arrow; they stay open while one of them is on screen. */
function Row(p: { title: string; state: LaneState | RunState; current: boolean; warnings?: string[]; subs?: SubChat[]; selected?: string; onClick(): void; onSub(lane: string): void }) {
  const [opened, setOpened] = useState(false);
  const open = opened || p.subs?.some((sub) => sub.lane.id === p.selected) === true;
  return (
    <li>
      <div className="chat-row">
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
        {p.subs !== undefined && (
          <button type="button" className="sub-toggle" aria-label={t('Sub-chats of {title}', { title: p.title })} aria-expanded={open} onClick={() => setOpened(!open)}>
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
              <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </button>
        )}
      </div>
      {open && p.subs !== undefined && (
        <ul className="sub-chats">
          {p.subs.map((sub) => (
            <li key={sub.lane.id}>
              <button type="button" className="lane" title={sub.label} aria-current={sub.lane.id === p.selected ? 'true' : undefined} onClick={() => p.onSub(sub.lane.id)}>
                <span className="dot" data-state={sub.lane.state} aria-hidden="true" />
                <span className="row-text">
                  <span>{sub.label}</span>
                </span>
                {/* a planner or a critic is removed once it has answered: that is no rejection */}
                {!(sub.lane.readOnly === true && sub.lane.state === 'rejected') && <StateBadge state={sub.lane.state} />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** Every piece of work as one list of chats, as in GPT or Claude: runs planned with several agents on top, then chats, newest first. */
export function ChatList(p: {
  lanes: LaneView[];
  runs: RunView[];
  /** The sub-chats of each chat, by its lane or run. */
  subs: Map<string, SubChat[]>;
  selected?: string;
  selectedRun?: string;
  onSelect(lane: string): void;
  onSelectSub(lane: string): void;
  onSelectRun(run: string): void;
  onStart(): void;
}) {
  const everyLane = [...p.lanes, ...[...p.subs.values()].flat().map((sub) => sub.lane)];
  return (
    <nav className="side-section" aria-label={t('Chats')}>
      <button type="button" className="side-action" aria-keyshortcuts="Meta+N" onClick={p.onStart}>
        {t('New chat')} <kbd aria-hidden="true">{MOD}N</kbd>
      </button>
      {p.lanes.length + p.runs.length === 0 ? (
        <p className="empty">{t('No chats yet.')}</p>
      ) : (
        <ul>
          {p.runs.toReversed().map((run) => (
            <Row
              key={`run ${run.id}`}
              title={titleOf(run.prompt, run.id)}
              state={run.state}
              current={run.id === p.selectedRun}
              subs={p.subs.get(run.id)}
              selected={p.selected}
              onClick={() => p.onSelectRun(run.id)}
              onSub={p.onSelectSub}
            />
          ))}
          {p.lanes.toReversed().map((lane) => (
            <Row
              key={lane.id}
              title={titleOf(lane.prompt, lane.id)}
              state={lane.state}
              current={lane.id === p.selected}
              warnings={overlapNotes(lane, everyLane)}
              subs={p.subs.get(lane.id)}
              selected={p.selected}
              onClick={() => p.onSelect(lane.id)}
              onSub={p.onSelectSub}
            />
          ))}
        </ul>
      )}
    </nav>
  );
}
