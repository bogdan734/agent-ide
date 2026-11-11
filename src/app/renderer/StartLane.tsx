import { useState, type FormEvent } from 'react';
import type { StartLaneRequest } from '../shared/ipc';

export function StartLane(p: { busy: boolean; onStart(request: StartLaneRequest): void; onCancel(): void }) {
  const [id, setId] = useState('');
  const [agent, setAgent] = useState('');
  const [task, setTask] = useState('');
  const [claims, setClaims] = useState('');
  const ready = id.trim() !== '' && agent.trim() !== '' && task.trim() !== '';

  const submit = (event: FormEvent) => {
    event.preventDefault();
    p.onStart({ id: id.trim(), agent: agent.trim(), prompt: task.trim(), claims: claims.split(/[\s,]+/).filter((path) => path !== '') });
  };

  return (
    <form className="start-lane" onSubmit={submit}>
      <h2>New lane</h2>
      <label>
        Lane id
        <input autoFocus value={id} placeholder="a1" onChange={(event) => setId(event.target.value)} />
      </label>
      <label>
        Agent
        <input value={agent} placeholder="a name from .cockpit.yml" onChange={(event) => setAgent(event.target.value)} />
      </label>
      <label>
        Task
        <textarea rows={4} value={task} onChange={(event) => setTask(event.target.value)} />
      </label>
      <label>
        Claims
        <input value={claims} aria-describedby="claims-hint" onChange={(event) => setClaims(event.target.value)} />
      </label>
      <small id="claims-hint" className="muted">
        Optional: paths this lane will touch, split by spaces or commas. Other lanes that claim the same paths get a warning.
      </small>
      <div className="actions">
        <button type="submit" className="primary" disabled={p.busy || !ready}>
          Start
        </button>
        <button type="button" onClick={p.onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
