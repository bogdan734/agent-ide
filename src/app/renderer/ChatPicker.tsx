import { useState } from 'react';
import type { Chat } from '../shared/ipc';
import { messageOf } from './message';
import { t } from '../shared/text';

type Chats = { state: 'idle' | 'loading' } | { state: 'failed'; message: string } | { state: 'loaded'; chats: Chat[] };

/** The earlier chats of one agent, asked for only when the person wants them; the picked one goes on in the new lane. */
export function ChatPicker(p: { load(): Promise<Chat[]>; chosen: string | undefined; onChoose(chat: string | undefined): void }) {
  const [chats, setChats] = useState<Chats>({ state: 'idle' });
  const load = () => {
    setChats({ state: 'loading' });
    p.load().then(
      (found) => setChats({ state: 'loaded', chats: found }),
      (error: unknown) => setChats({ state: 'failed', message: messageOf(error) }),
    );
  };
  if (chats.state === 'loaded') {
    if (chats.chats.length === 0) return <small className="muted">{t('This agent has no earlier chats for this repository.')}</small>;
    return (
      <label>
        {t('Chat')}
        <select value={p.chosen ?? ''} onChange={(event) => p.onChoose(event.target.value === '' ? undefined : event.target.value)}>
          <option value="">{t('A new chat')}</option>
          {chats.chats.map((chat) => (
            <option key={chat.id} value={chat.id}>
              {chat.title}
              {chat.updatedAt !== undefined && ` · ${chat.updatedAt.slice(0, 10)}`}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <div className="actions">
      <button type="button" disabled={chats.state === 'loading'} onClick={load}>
        {t("Show this agent's chats")}
      </button>
      {chats.state === 'failed' && (
        <span role="alert" className="error">
          {chats.message}
        </span>
      )}
    </div>
  );
}
