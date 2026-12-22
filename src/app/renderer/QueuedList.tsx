import type { QueuedMessage } from '../shared/ipc';
import { t } from '../shared/text';

/** Messages that have not started, in the order they will: each can be taken out, and one that could not start says why. */
export function QueuedList(p: { messages: QueuedMessage[]; onRemove(id: string): void }) {
  return (
    <ul className="queued">
      {p.messages.map((message) => (
        <li key={message.id}>
          <span className="queued-text">{message.text}</span>
          <button type="button" aria-label={t('Remove “{text}” from the queue', { text: message.text })} onClick={() => p.onRemove(message.id)}>
            ×
          </button>
          {message.error !== undefined && <small className="error">{message.error}</small>}
        </li>
      ))}
    </ul>
  );
}
