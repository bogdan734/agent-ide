import { useEffect, useRef, type ReactNode } from 'react';
import type { AgentEvent } from '../shared/ipc';

function Entry({ event }: { event: AgentEvent }) {
  switch (event.type) {
    case 'message':
      return <p className={event.kind === 'user' ? 'user-message' : event.kind}>{event.text}</p>;
    case 'tool':
      return (
        <p className="tool" data-status={event.status}>
          ⚙ {event.title} <small>{event.status}</small>
        </p>
      );
    case 'permission':
      return <p className="tool">{event.bypassed === true ? '✓ allowed by bypass' : '? asked'}: {event.title}</p>;
    case 'question':
      return <p className="tool">? asked: {event.title}</p>;
    case 'done':
      return <p className="done">Turn ended: {event.stopReason}</p>;
    case 'error':
      return <p className="error">{event.message}</p>;
  }
}

/** The lane's conversation: the task, what the agent did, and what follows it. It keeps the newest entry in view. */
export function Transcript({ log, task, follow, children }: { log: AgentEvent[]; task: string; follow?: unknown; children?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current !== null) box.current.scrollTop = box.current.scrollHeight;
  }, [log, follow]);
  return (
    <div className="transcript" ref={box} role="log" aria-live="off" aria-label="Agent transcript">
      {task !== '' && <p className="user-message">{task}</p>}
      {log.map((event, index) => (
        <Entry key={index} event={event} />
      ))}
      {children}
    </div>
  );
}
