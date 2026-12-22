import { useState } from 'react';
import { copyText } from './copy';
import { messageOf } from './message';
import { t } from '../shared/text';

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
  const done = copy?.text === text ? copy : undefined; // a copy says nothing about a block that has changed since
  return (
    <div className="agent-block">
      <pre aria-label={t('Block for .cockpit.yml')}>{text}</pre>
      <div className="actions">
        <button
          type="button"
          className="primary"
          onClick={() =>
            void copyText(text).then(
              () => setCopy({ text }),
              (error: unknown) => setCopy({ text, failure: messageOf(error) }),
            )
          }
        >
          {t('Copy')}
        </button>
        {done !== undefined && (
          <span role="status" className="muted">
            {done.failure === undefined ? t('Copied') : t('Could not copy: {reason}. Select the text and copy it yourself.', { reason: done.failure })}
          </span>
        )}
      </div>
    </div>
  );
}
