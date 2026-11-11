import { useState } from 'react';
import { messageOf } from './message';

/** The text of an entry for `.cockpit.yml` with a button that copies it; or, when `build` throws, what the value was refused for. */
export function AgentBlock(p: { build(): string }) {
  const [copy, setCopy] = useState<{ text: string; failure?: string }>();
  let text: string;
  try {
    text = p.build();
  } catch (error) {
    return (
      <p role="alert" className="error">
        {messageOf(error)}
      </p>
    );
  }
  const write = () => (navigator.clipboard === undefined ? Promise.reject(new Error('the clipboard is not available here')) : navigator.clipboard.writeText(text));
  const done = copy?.text === text ? copy : undefined; // a copy says nothing about a block that has changed since
  return (
    <div className="agent-block">
      <pre aria-label="Block for .cockpit.yml">{text}</pre>
      <div className="actions">
        <button
          type="button"
          className="primary"
          onClick={() =>
            void write().then(
              () => setCopy({ text }),
              (error: unknown) => setCopy({ text, failure: messageOf(error) }),
            )
          }
        >
          Copy
        </button>
        {done !== undefined && (
          <span role="status" className="muted">
            {done.failure === undefined ? 'Copied' : `Could not copy: ${done.failure}. Select the text and copy it yourself.`}
          </span>
        )}
      </div>
    </div>
  );
}
