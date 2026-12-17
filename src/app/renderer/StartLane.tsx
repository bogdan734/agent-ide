import { useState, type FormEvent, type KeyboardEvent } from 'react';
import type { StartLaneRequest } from '../shared/ipc';
import { MOD } from './shortcuts';

/** A lane to make; without `agent` the person works in it, in its terminal. */
export type NewLane = Omit<StartLaneRequest, 'agent'> & { agent?: string };

export function StartLane(p: { agents: string[]; nextId: string; busy: boolean; onStart(lane: NewLane): void; onCancel(): void }) {
  const [id, setId] = useState(p.nextId);
  const [agent, setAgent] = useState(p.agents[0] ?? ''); // the first one the config names
  const [task, setTask] = useState('');
  const [claims, setClaims] = useState('');
  const byHand = agent === '';
  const ready = id.trim() !== '' && (byHand || task.trim() !== '');

  const start = () => {
    if (ready && !p.busy) p.onStart({ id: id.trim(), agent: byHand ? undefined : agent, prompt: task.trim(), claims: claims.split(/[\s,]+/).filter((path) => path !== '') });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    start();
  };
  // Cmd+Enter (Ctrl+Enter) starts from inside the task, where Enter is a new line.
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    start();
  };

  return (
    <form className="start-lane" onSubmit={submit}>
      <h2>New lane</h2>
      <label>
        Task
        <textarea autoFocus rows={6} value={task} placeholder={byHand ? 'Optional: what it is about, to word the commit' : 'What should the agent do?'} onChange={(event) => setTask(event.target.value)} onKeyDown={onKey} />
      </label>
      <div className="fields">
        <label>
          Agent
          <select value={agent} onChange={(event) => setAgent(event.target.value)}>
            {p.agents.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
            <option value="">No agent: I work in its terminal</option>
          </select>
        </label>
        <label>
          Lane id
          <input value={id} onChange={(event) => setId(event.target.value)} />
        </label>
        <label>
          Claims
          <input value={claims} aria-describedby="claims-hint" onChange={(event) => setClaims(event.target.value)} />
        </label>
      </div>
      <small id="claims-hint" className="muted">
        Claims are optional: paths this lane will touch, split by spaces or commas. Other lanes that claim the same paths get a warning.
      </small>
      <div className="actions">
        <button type="submit" className="primary" disabled={p.busy || !ready}>
          Start
        </button>
        <button type="button" onClick={p.onCancel}>
          Cancel
        </button>
        <kbd aria-hidden="true">{MOD}↩</kbd>
      </div>
    </form>
  );
}
