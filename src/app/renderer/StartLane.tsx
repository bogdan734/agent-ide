import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { CONTEXT } from '../../core/chat-export';
import type { Chat, StartLaneRequest } from '../shared/ipc';
import { AddFile } from './AddFile';
import { ChatPicker } from './ChatPicker';
import { ImportChat } from './ImportChat';
import { usePromptTools, type PromptApi } from './PromptTools';
import { t } from '../shared/text';

/** A lane to make: with no `agent` the person works in it, in its terminal. */
export type NewLane = Omit<StartLaneRequest, 'agent'> & { agent?: string };

const AUTO = '*auto'; // no agent can be named so: an agent name starts with a letter or a digit

/**
 * The box a new piece of work starts from: what to do, and who does it. On auto it goes to the queue, so the next one
 * can be typed at once; the rest waits under Options.
 */
export function StartLane(p: {
  task: string;
  onTask(change: string | ((task: string) => string)): void;
  onSend(task: string): void;
  agents: string[];
  nextId: string;
  busy: boolean;
  loadChats(agent: string): Promise<Chat[]>;
  tools?: PromptApi;
  onStart(lane: NewLane): void;
  onPlan(): void;
  onCancel?(): void;
}) {
  const [id, setId] = useState(p.nextId);
  const [agent, setAgent] = useState(AUTO);
  const [chat, setChat] = useState<string>();
  const [claims, setClaims] = useState('');
  const { task, onTask: setTask } = p;
  const tools = usePromptTools(p.tools, setTask);
  const byHand = agent === '';
  const auto = agent === AUTO;
  const ready = (auto || id.trim() !== '') && (byHand || (task.split(CONTEXT)[0] as string).trim() !== ''); // a brought-in chat is not a task

  const start = () => {
    if (!ready || p.busy) return;
    if (auto) {
      p.onSend(task.trim());
      setTask('');
      return;
    }
    const paths = claims.split(/[\s,]+/).filter((path) => path !== '');
    p.onStart({ id: id.trim(), prompt: task.trim(), claims: paths, agent: byHand ? undefined : agent, ...(chat === undefined ? {} : { chat }) });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    start();
  };
  // Enter starts, as in Cursor; Shift+Enter is a new line. Not while an input method is still composing a word.
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    start();
  };

  return (
    <form className="start-lane" onSubmit={submit}>
      <h2>{t('What should an agent do?')}</h2>
      <div className="prompt-box">
        <textarea
          {...tools.props}
          autoFocus
          rows={3}
          aria-label={t('Task')}
          value={task}
          placeholder={byHand ? t('Optional: what it is about, to word the commit') : t('Plan, fix or build anything')}
          onChange={(event) => setTask(event.target.value)}
          onKeyDown={onKey}
        />
        <div className="prompt-bar">
          <select
            aria-label={t('Agent')}
            value={agent}
            onChange={(event) => {
              setAgent(event.target.value);
              setChat(undefined); // a chat belongs to the agent that held it
            }}
          >
            <option value={AUTO}>{t('Auto: picks the model by the task')}</option>
            {p.agents.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
            <option value="">{t('No agent: I work in its terminal')}</option>
          </select>
          <span className="tools">{tools.buttons}</span>
          <button type="submit" className="send" aria-label={t('Start')} disabled={p.busy || !ready}>
            ↑
          </button>
        </div>
      </div>
      {tools.failed !== undefined && <small className="warn">{tools.failed}</small>}
      {task.startsWith(CONTEXT) && <small className="warn">{t('Write what to do now at the top, above the chat.')}</small>}
      <details className="more">
        <summary>{t('Options')}</summary>
        {!auto && (
          <>
            <label>
              {t('Lane id')}
              <input value={id} onChange={(event) => setId(event.target.value)} />
            </label>
            <label>
              {t('Claims')}
              <input value={claims} aria-describedby="claims-hint" onChange={(event) => setClaims(event.target.value)} />
            </label>
            <small id="claims-hint" className="muted">
              {t('Paths this lane will touch, split by spaces or commas. Other lanes that claim the same paths get a warning.')}
            </small>
          </>
        )}
        {!auto && !byHand && <ChatPicker key={agent} load={() => p.loadChats(agent)} chosen={chat} onChoose={setChat} />}
        {!byHand && (
          <>
            <AddFile onAdd={(text) => setTask((written) => written + text)} />
            <ImportChat onAdd={(context) => setTask((written) => written + context)} />
          </>
        )}
        <button type="button" className="quiet" onClick={p.onPlan}>
          {t('Plan with several agents…')}
        </button>
      </details>
      <p className="muted hint">
        {auto ? t('The cheapest agent that fits writes it, a stronger one if the check fails.') : byHand ? t('Its terminal opens in a worktree of its own.') : t('It works in a worktree of its own.')}{' '}
        <kbd>↩</kbd> {t('start')} <kbd>⇧↩</kbd> {t('new line')}
      </p>
      {p.onCancel !== undefined && (
        <button type="button" className="quiet" onClick={p.onCancel}>
          {t('Cancel')}
        </button>
      )}
    </form>
  );
}
