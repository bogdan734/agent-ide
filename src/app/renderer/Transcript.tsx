import { useEffect, useRef, type ReactNode } from 'react';
import type { AgentEvent } from '../shared/ipc';
import { Markdown } from './Markdown';

type Step = Extract<AgentEvent, { type: 'tool' | 'permission' }>;

/** The log with what the agent did in one go kept together. */
function grouped(log: AgentEvent[]): (Exclude<AgentEvent, Step> | Step[])[] {
  const items: (Exclude<AgentEvent, Step> | Step[])[] = [];
  for (const event of log) {
    const last = items.at(-1);
    if (event.type !== 'tool' && event.type !== 'permission') items.push(event);
    else if (Array.isArray(last)) last.push(event);
    else items.push([event]);
  }
  return items;
}

function StepLine({ step }: { step: Step }) {
  if (step.type === 'permission') {
    return <p className="tool">{step.bypassed === true ? '✓ allowed by bypass' : '? asked'}: {step.title}</p>;
  }
  return (
    <p className="tool" data-status={step.status}>
      ⚙ {step.title} <small>{step.status}</small>
    </p>
  );
}

/** One step shows as it is; more of them fold into a line with their number and what is going on now. */
function Steps({ steps }: { steps: Step[] }) {
  const tools = steps.flatMap((step) => (step.type === 'tool' ? [step] : []));
  const lines = steps.map((step, index) => <StepLine key={index} step={step} />);
  if (tools.length < 2) return <>{lines}</>;
  const failed = tools.filter((tool) => tool.status === 'failed').length;
  const current = tools.findLast((tool) => tool.status === 'pending' || tool.status === 'running');
  return (
    <details className="steps">
      <summary>{`${tools.length} steps${failed > 0 ? `, ${failed} failed` : ''}${current === undefined ? '' : ` · ${current.title}`}`}</summary>
      {lines}
    </details>
  );
}

function Entry({ event }: { event: Exclude<AgentEvent, Step> }) {
  switch (event.type) {
    case 'message':
      if (event.kind === 'agent') return <Markdown text={event.text} />;
      if (event.kind === 'thought') {
        return (
          <details className="thinking">
            <summary>Thinking</summary>
            <p>{event.text}</p>
          </details>
        );
      }
      return <p className={event.kind === 'user' ? 'user-message' : 'notice'}>{event.text}</p>;
    case 'question':
      return <p className="tool">? asked: {event.title}</p>;
    case 'done':
      return event.stopReason === 'end_turn' ? null : <p className="done">Stopped: {event.stopReason}</p>;
    case 'error':
      return <p className="error">{event.message}</p>;
  }
}

/** The lane's conversation: the task, what the agent did, and what follows it. It keeps the newest entry in view. */
export function Transcript({ log, task, working, follow, children }: { log: AgentEvent[]; task: string; working?: boolean; follow?: unknown; children?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current !== null) box.current.scrollTop = box.current.scrollHeight;
  }, [log, follow]);
  return (
    <div className="transcript" ref={box} role="log" aria-live="off" aria-label="Agent transcript">
      {task !== '' && <p className="user-message">{task}</p>}
      {grouped(log).map((item, index) => (Array.isArray(item) ? <Steps key={index} steps={item} /> : <Entry key={index} event={item} />))}
      {working === true && <p className="working">Working…</p>}
      {children}
    </div>
  );
}
