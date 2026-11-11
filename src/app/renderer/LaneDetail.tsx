import { useState, type FormEvent } from 'react';
import type { LaneState, LaneView } from '../shared/ipc';
import { CostLine } from './CostLine';
import { StateBadge } from './StateBadge';
import { Transcript } from './Transcript';

// The states in which the cockpit accepts a follow-up prompt or a gate run, and a reject (its IDLE_STATES and REJECTABLE_STATES).
const IDLE: LaneState[] = ['review', 'gate-ok', 'gate-failed'];
const REJECTABLE: LaneState[] = ['running', ...IDLE, 'failed'];

export function LaneDetail(p: { lane: LaneView; onPrompt(text: string): void; onGate(): void; onMerge(): void; onReject(): void }) {
  const { lane } = p;
  const idle = IDLE.includes(lane.state);
  const [text, setText] = useState('');
  const [confirming, setConfirming] = useState(false);

  const send = (event: FormEvent) => {
    event.preventDefault();
    p.onPrompt(text.trim());
    setText('');
  };

  return (
    <section className="lane-detail" aria-label={`Lane ${lane.id}`}>
      <header>
        <h2>{lane.id}</h2>
        <StateBadge state={lane.state} />
        <span className="muted">{lane.agent}</span>
        <code>{lane.branch}</code>
      </header>
      <p className="task">{lane.prompt}</p>
      {lane.cost !== undefined && <CostLine cost={lane.cost} />}
      {lane.error !== undefined && (
        <p role="alert" className="error">
          {lane.error}
        </p>
      )}
      {lane.conflicts !== undefined && <p className="warn">Conflicts with the base branch in {lane.conflicts.join(', ')}.</p>}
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
      <Transcript log={lane.log} />
      <form className="follow-up" onSubmit={send}>
        <textarea
          aria-label="Follow-up"
          placeholder="Ask for a change"
          rows={2}
          value={text}
          disabled={!idle}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" disabled={!idle || text.trim() === ''}>
          Send
        </button>
      </form>
      <div className="actions">
        <button type="button" onClick={p.onGate} disabled={!idle}>
          Run gate
        </button>
        <button type="button" className="primary" onClick={p.onMerge} disabled={lane.state !== 'gate-ok'}>
          Merge
        </button>
        {confirming ? (
          <span className="confirm">
            <span>Reject this lane? Its work is lost.</span>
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
        ) : (
          <button type="button" onClick={() => setConfirming(true)} disabled={!REJECTABLE.includes(lane.state)}>
            Reject lane
          </button>
        )}
      </div>
    </section>
  );
}
