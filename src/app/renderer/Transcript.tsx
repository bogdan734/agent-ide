import { useEffect, useRef } from 'react';
import type { AgentEvent } from '../shared/ipc';

function Entry({ event }: { event: AgentEvent }) {
  switch (event.type) {
    case 'message':
      return <p className={event.kind}>{event.text}</p>;
    case 'tool':
      return (
        <p className="tool" data-status={event.status}>
          ⚙ {event.title} <small>{event.status}</small>
        </p>
      );
    case 'permission':
    case 'question':
      return <p className="tool">? asked: {event.title}</p>;
    case 'done':
      return <p className="done">Turn ended: {event.stopReason}</p>;
    case 'error':
      return <p className="error">{event.message}</p>;
  }
}

/** The agent's transcript; it follows the newest entry. */
export function Transcript({ log }: { log: AgentEvent[] }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current !== null) box.current.scrollTop = box.current.scrollHeight;
  }, [log]);
  return (
    <div className="transcript" ref={box} role="log" aria-live="off" aria-label="Agent transcript">
      {log.map((event, index) => (
        <Entry key={index} event={event} />
      ))}
    </div>
  );
}
