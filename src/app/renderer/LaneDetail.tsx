import { useId, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { LaneState, LaneView, Note, QueuedMessage } from '../shared/ipc';
import type { Chat } from './chats';
import { CostLine } from './CostLine';
import { messageOf } from './message';
import { usePromptTools, type PromptApi } from './PromptTools';
import { QueuedList } from './QueuedList';
import { StateBadge } from './StateBadge';
import { titleOf } from './title';
import { Transcript } from './Transcript';

// The states in which the cockpit accepts a follow-up prompt or a gate run, and a reject (its IDLE_STATES and REJECTABLE_STATES).
const IDLE: LaneState[] = ['review', 'gate-ok', 'gate-failed'];
const REJECTABLE: LaneState[] = ['running', ...IDLE, 'failed'];
const ENDED: LaneState[] = ['merged', 'rejected', 'failed']; // no message will reach a chat in one of these

export function LaneDetail(p: {
  lane: LaneView;
  /** Set when a quick run answers this chat: what the person sent, who worked on it before, what stopped it. */
  chat?: Chat;
  changes?: { count: number; shown: boolean; onToggle(): void };
  /** Sends a message: it goes now, or waits in the queue while the chat works. */
  onPrompt(text: string): void;
  queued?: QueuedMessage[];
  onUnqueue?(id: string): void;
  onApply(): void;
  tools?: PromptApi;
  onSummarize(): Promise<string>;
  notes?: Note[];
  follow?: boolean;
  onFollow?(): void;
  onRemoveNote?(id: string): void;
  onSendNotes?(): void;
  onGate(): void;
  onMerge(): void;
  onReject(): void;
}) {
  const { lane, changes } = p;
  const idle = IDLE.includes(lane.state);
  const free = idle && lane.busy !== true; // nothing else is being done to the lane
  const live = !ENDED.includes(lane.state);
  const [text, setText] = useState('');
  const [confirming, setConfirming] = useState(false);
  const menu = useId();
  const tools = usePromptTools(live ? p.tools : undefined, setText);
  const [summary, setSummary] = useState<{ text?: string; failed?: string }>();
  const sendable = live && text.trim() !== '';
  const asked = p.chat?.asked ?? lane.prompt;
  const problem = lane.error ?? p.chat?.error;

  const summarize = () => {
    setSummary({});
    p.onSummarize().then(
      (made) => setSummary({ text: made }),
      (error: unknown) => setSummary({ failed: messageOf(error) }),
    );
  };
  const send = () => {
    if (!sendable) return;
    p.onPrompt(text.trim());
    setText('');
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send();
  };
  // Enter sends, as in Codex; Shift+Enter is a new line. Not while an input method is still composing a word.
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  };

  return (
    <section className="thread" aria-label={`Lane ${lane.id}`}>
      <header className="thread-header">
        <h2 title={asked}>{titleOf(asked, lane.id)}</h2>
        <StateBadge state={lane.state} />
        <span className="chip">{lane.agent ?? 'by hand'}</span>
        {lane.applied === true && <span className="chip applied">✓ applied</span>}
        <div className="thread-actions">
          {confirming && (
            <span className="confirm">
              <span>Discard what this chat did? Its work is lost.</span>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  setConfirming(false);
                  p.onReject();
                }}
              >
                Discard
              </button>
              <button type="button" onClick={() => setConfirming(false)}>
                Keep
              </button>
            </span>
          )}
          {changes !== undefined && (
            <button type="button" aria-pressed={changes.shown} aria-keyshortcuts="Meta+Alt+B" onClick={changes.onToggle}>
              Changes <span className="count">{changes.count}</span>
            </button>
          )}
          <button type="button" className="primary" title="Check the work and put it into the project; the chat goes on" onClick={p.onApply} disabled={!free || lane.applied === true}>
            Apply
          </button>
          <button type="button" className="more" aria-label="More actions" popoverTarget={menu}>
            ⋯
          </button>
          <div id={menu} popover="auto" className="menu">
            {p.onFollow !== undefined && (
              <button type="button" title="Open each file the agent works on" aria-pressed={p.follow === true} popoverTarget={menu} popoverTargetAction="hide" onClick={p.onFollow}>
                Follow
              </button>
            )}
            {changes !== undefined && changes.count > 0 && (
              <button
                type="button"
                title="A few lines on the change, by the worker agent"
                popoverTarget={menu}
                popoverTargetAction="hide"
                disabled={summary !== undefined && summary.text === undefined && summary.failed === undefined}
                onClick={summarize}
              >
                Summarize
              </button>
            )}
            <button type="button" popoverTarget={menu} popoverTargetAction="hide" onClick={p.onGate} disabled={!free}>
              Run gate
            </button>
            <button type="button" title="Put the work into the project and close the chat" popoverTarget={menu} popoverTargetAction="hide" onClick={p.onMerge} disabled={lane.state !== 'gate-ok' || lane.busy === true}>
              Merge
            </button>
            <button type="button" popoverTarget={menu} popoverTargetAction="hide" onClick={() => setConfirming(true)} disabled={!REJECTABLE.includes(lane.state) || confirming}>
              Discard work
            </button>
          </div>
        </div>
      </header>
      {problem !== undefined && (
        <p role="alert" className="error banner">
          {problem}
        </p>
      )}
      {lane.conflicts !== undefined && <p className="warn banner">Conflicts with the base branch in {lane.conflicts.join(', ')}.</p>}
      <Transcript
        log={p.chat?.from === undefined ? lane.log : [{ type: 'message', kind: 'notice', text: `${lane.agent} took over from ${p.chat.from}.` }, ...lane.log]}
        task={lane.resumed === true ? '' : asked}
        working={lane.state === 'running'}
        follow={lane.gate}
      >
        {lane.gate !== undefined && (
          <div className="gate" data-ok={lane.gate.ok}>
            <strong>{lane.gate.ok ? 'Gate passed' : 'Gate failed'}</strong>
            <span className="muted">
              {' '}
              exit {lane.gate.code}, {lane.gate.durationMs} ms
            </span>
            <pre>{lane.gate.tail}</pre>
          </div>
        )}
        {lane.cost !== undefined && <CostLine cost={lane.cost} />}
        {summary !== undefined && (
          <div className="summary" aria-live="polite">
            <strong>Summary</strong>
            {summary.failed !== undefined ? <p className="error">{summary.failed}</p> : <p>{summary.text ?? 'The worker agent is reading the change…'}</p>}
          </div>
        )}
      </Transcript>
      {lane.agent !== undefined && (p.notes?.length ?? 0) > 0 && (
        <section className="notes-box" aria-label="Notes for the agent">
          <ul>
            {p.notes?.map((note) => (
              <li key={note.id}>
                <code>
                  {note.file}:{note.line}
                </code>{' '}
                {note.text}
                <button type="button" aria-label={`Remove note on ${note.file} line ${note.line}`} onClick={() => p.onRemoveNote?.(note.id)}>
                  ×
                </button>
              </li>
            ))}
          </ul>
          <button type="button" disabled={!idle} onClick={p.onSendNotes}>
            Send to agent
          </button>
        </section>
      )}
      {(p.queued?.length ?? 0) > 0 && (
        <section className="queued-box" aria-label="Queued messages">
          <QueuedList messages={p.queued ?? []} onRemove={(id) => p.onUnqueue?.(id)} />
        </section>
      )}
      {lane.agent === undefined ? (
        <p className="muted by-hand">No agent works here: use the lane's terminal (Ctrl+`), then run the gate and merge.</p>
      ) : (
        <form className="composer" onSubmit={submit}>
          <textarea
            {...tools.props}
            aria-label="Follow-up"
            placeholder={idle ? 'Ask for a change' : 'Write the next message: it waits its turn'}
            rows={3}
            value={text}
            disabled={!live}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKey}
          />
          <div className="composer-bar">
            <span className="muted hint">Enter to send, Shift+Enter for a new line</span>
            <span className="tools">{tools.buttons}</span>
            <button type="submit" className="send" aria-label="Send" disabled={!sendable}>
              ↑
            </button>
          </div>
          {tools.failed !== undefined && <small className="warn">{tools.failed}</small>}
        </form>
      )}
    </section>
  );
}
