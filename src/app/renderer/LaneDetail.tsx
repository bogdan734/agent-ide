import { useId, useState } from 'react';
import type { LaneState, LaneView, Note, QueuedMessage } from '../shared/ipc';
import type { Chat } from './chats';
import { Composer } from './Composer';
import { CostLine } from './CostLine';
import { messageOf } from './message';
import type { PromptApi } from './PromptTools';
import { QueuedList } from './QueuedList';
import { StateBadge } from './StateBadge';
import { titleOf } from './title';
import { Transcript } from './Transcript';
import { t } from '../shared/text';

// The states in which the cockpit accepts a follow-up prompt or a gate run, and a reject (its IDLE_STATES and REJECTABLE_STATES).
export const IDLE: LaneState[] = ['review', 'gate-ok', 'gate-failed'];
const REJECTABLE: LaneState[] = ['running', ...IDLE, 'failed'];
export const ENDED: LaneState[] = ['merged', 'rejected', 'failed']; // no message will reach a chat in one of these

export function LaneDetail(p: {
  lane: LaneView;
  /** Set when a quick run answers this chat: what the person sent, who worked on it before, what stopped it. */
  chat?: Chat;
  /** Whether the cursor goes to the message box when the chat opens: not from under a dialog. */
  focus?: boolean;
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
  const [confirming, setConfirming] = useState(false);
  const menu = useId();
  const [summary, setSummary] = useState<{ text?: string; failed?: string }>();
  const asked = p.chat?.asked ?? lane.prompt;
  const problem = lane.error ?? p.chat?.error;

  const summarize = () => {
    setSummary({});
    p.onSummarize().then(
      (made) => setSummary({ text: made }),
      (error: unknown) => setSummary({ failed: messageOf(error) }),
    );
  };
  return (
    <section className="thread" aria-label={t('Lane {id}', { id: lane.id })}>
      <header className="thread-header">
        <h2 title={asked}>{titleOf(asked, lane.id)}</h2>
        <StateBadge state={lane.state} />
        <span className="chip">{lane.agent ?? t('by hand')}</span>
        {lane.applied === true && <span className="chip applied">{t('✓ applied')}</span>}
        <div className="thread-actions">
          {confirming && (
            <span className="confirm">
              <span>{t('Discard what this chat did? Its work is lost.')}</span>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  setConfirming(false);
                  p.onReject();
                }}
              >
                {t('Discard')}
              </button>
              <button type="button" onClick={() => setConfirming(false)}>
                {t('Keep')}
              </button>
            </span>
          )}
          {changes !== undefined && (
            <button type="button" aria-pressed={changes.shown} aria-keyshortcuts="Meta+Alt+B" onClick={changes.onToggle}>
              {t('Changes')} <span className="count">{changes.count}</span>
            </button>
          )}
          <button type="button" className="primary" title={t('Check the work and put it into the project; the chat goes on')} onClick={p.onApply} disabled={!free || lane.applied === true}>
            {t('Apply')}
          </button>
          <button type="button" className="more" aria-label={t('More actions')} popoverTarget={menu}>
            ⋯
          </button>
          <div id={menu} popover="auto" className="menu">
            {p.onFollow !== undefined && (
              <button type="button" title={t('Open each file the agent works on')} aria-pressed={p.follow === true} popoverTarget={menu} popoverTargetAction="hide" onClick={p.onFollow}>
                {t('Follow')}
              </button>
            )}
            {changes !== undefined && changes.count > 0 && (
              <button
                type="button"
                title={t('A few lines on the change, by the worker agent')}
                popoverTarget={menu}
                popoverTargetAction="hide"
                disabled={summary !== undefined && summary.text === undefined && summary.failed === undefined}
                onClick={summarize}
              >
                {t('Summarize')}
              </button>
            )}
            <button type="button" popoverTarget={menu} popoverTargetAction="hide" onClick={p.onGate} disabled={!free}>
              {t('Run gate')}
            </button>
            <button type="button" title={t('Put the work into the project and close the chat')} popoverTarget={menu} popoverTargetAction="hide" onClick={p.onMerge} disabled={lane.state !== 'gate-ok' || lane.busy === true}>
              {t('Merge')}
            </button>
            <button type="button" popoverTarget={menu} popoverTargetAction="hide" onClick={() => setConfirming(true)} disabled={!REJECTABLE.includes(lane.state) || confirming}>
              {t('Discard work')}
            </button>
          </div>
        </div>
      </header>
      {problem !== undefined && (
        <p role="alert" className="error banner">
          {problem}
        </p>
      )}
      {lane.conflicts !== undefined && <p className="warn banner">{t('Conflicts with the base branch in {files}.', { files: lane.conflicts.join(', ') })}</p>}
      <Transcript
        log={p.chat?.from === undefined ? lane.log : [{ type: 'message', kind: 'notice', text: t('{agent} took over from {from}.', { agent: lane.agent ?? '', from: p.chat.from }) }, ...lane.log]}
        task={lane.resumed === true ? '' : asked}
        working={lane.state === 'running'}
        follow={lane.gate}
      >
        {lane.gate !== undefined && (
          <div className="gate" data-ok={lane.gate.ok}>
            <strong>{lane.gate.ok ? t('Gate passed') : t('Gate failed')}</strong>
            <span className="muted">
              {' '}
              {t('exit {code}, {ms} ms', { code: lane.gate.code, ms: lane.gate.durationMs })}
            </span>
            <pre>{lane.gate.tail}</pre>
          </div>
        )}
        {lane.cost !== undefined && <CostLine cost={lane.cost} />}
        {summary !== undefined && (
          <div className="summary" aria-live="polite">
            <strong>{t('Summary')}</strong>
            {summary.failed !== undefined ? <p className="error">{summary.failed}</p> : <p>{summary.text ?? t('The worker agent is reading the change…')}</p>}
          </div>
        )}
      </Transcript>
      {lane.agent !== undefined && (p.notes?.length ?? 0) > 0 && (
        <section className="notes-box" aria-label={t('Notes for the agent')}>
          <ul>
            {p.notes?.map((note) => (
              <li key={note.id}>
                <code>
                  {note.file}:{note.line}
                </code>{' '}
                {note.text}
                <button type="button" aria-label={t('Remove note on {file} line {line}', { file: note.file, line: note.line })} onClick={() => p.onRemoveNote?.(note.id)}>
                  ×
                </button>
              </li>
            ))}
          </ul>
          <button type="button" disabled={!idle} onClick={p.onSendNotes}>
            {t('Send to agent')}
          </button>
        </section>
      )}
      {(p.queued?.length ?? 0) > 0 && (
        <section className="queued-box" aria-label={t('Queued messages')}>
          <QueuedList messages={p.queued ?? []} onRemove={(id) => p.onUnqueue?.(id)} />
        </section>
      )}
      {lane.agent === undefined ? (
        <p className="muted by-hand">{t("No agent works here: use the lane's terminal (Ctrl+`), then run the gate and merge.")}</p>
      ) : (
        <Composer live={live} focus={p.focus} tools={p.tools} placeholder={idle ? t('Ask for a change') : t('Write the next message: it waits its turn')} onSend={p.onPrompt} />
      )}
    </section>
  );
}
