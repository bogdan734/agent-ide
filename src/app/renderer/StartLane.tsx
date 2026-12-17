import { useState, type FormEvent, type KeyboardEvent } from 'react';
import type { Chat, StartLaneRequest } from '../shared/ipc';
import { CONTEXT } from '../../core/chat-export';
import { ChatPicker } from './ChatPicker';
import { ImportChat } from './ImportChat';
import { MOD } from './shortcuts';

/** A lane to make: with `auto` a quick run picks the agent by the task; with no `agent` the person works in it, in its terminal. */
export type NewLane = Omit<StartLaneRequest, 'agent'> & { agent?: string; auto?: true };

const AUTO = '*auto'; // no agent can be named so: an agent name starts with a letter or a digit

export function StartLane(p: { agents: string[]; nextId: string; busy: boolean; loadChats(agent: string): Promise<Chat[]>; onStart(lane: NewLane): void; onCancel(): void }) {
  const [id, setId] = useState(p.nextId);
  const [agent, setAgent] = useState(AUTO);
  const [chat, setChat] = useState<string>();
  const [task, setTask] = useState('');
  const [claims, setClaims] = useState('');
  const byHand = agent === '';
  const auto = agent === AUTO;
  const ready = id.trim() !== '' && (byHand || (task.split(CONTEXT)[0] as string).trim() !== ''); // a brought-in chat is not a task

  const start = () => {
    if (!ready || p.busy) return;
    const lane = { id: id.trim(), prompt: task.trim(), claims: auto ? [] : claims.split(/[\s,]+/).filter((path) => path !== '') };
    if (auto) p.onStart({ ...lane, auto });
    else p.onStart({ ...lane, agent: byHand ? undefined : agent, ...(chat === undefined ? {} : { chat }) });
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
      {task.startsWith(CONTEXT) && <small className="warn">Write what to do now at the top, above the chat.</small>}
      <div className="fields">
        <label>
          Agent
          <select
            value={agent}
            onChange={(event) => {
              setAgent(event.target.value);
              setChat(undefined); // a chat belongs to the agent that held it
            }}
          >
            <option value={AUTO}>Auto: picks the model by the task</option>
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
        {!auto && (
          <label>
            Claims
            <input value={claims} aria-describedby="claims-hint" onChange={(event) => setClaims(event.target.value)} />
          </label>
        )}
      </div>
      {!auto && !byHand && <ChatPicker key={agent} load={() => p.loadChats(agent)} chosen={chat} onChoose={setChat} />}
      {!byHand && <ImportChat onAdd={(context) => setTask((written) => written + context)} />}
      {auto ? (
        <small className="muted">The cheapest agent that fits the task writes it, a stronger one if the gate fails. The gate runs by itself.</small>
      ) : (
        <small id="claims-hint" className="muted">
          Claims are optional: paths this lane will touch, split by spaces or commas. Other lanes that claim the same paths get a warning.
        </small>
      )}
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
