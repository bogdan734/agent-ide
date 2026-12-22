import { useState } from 'react';
import { contextOf, parseChatExport, type ExportedChat } from '../../core/chat-export';
import { messageOf } from './message';
import { t } from '../shared/text';

/** Brings a chat of the ChatGPT or Claude app into a task, from the app's own data export. Nothing leaves this machine until the lane starts. */
export function ImportChat(p: { onAdd(context: string): void }) {
  const [chats, setChats] = useState<ExportedChat[]>();
  const [problem, setProblem] = useState<string>();

  const read = async (file: File) => {
    setChats(undefined);
    setProblem(undefined);
    try {
      setChats(parseChatExport(await file.text()));
    } catch (error) {
      setProblem(messageOf(error));
    }
  };

  return (
    <details className="import-chat">
      <summary>{t('Bring in a chat from the ChatGPT or Claude app')}</summary>
      <p className="muted">
        {t('Export your data in the app (ChatGPT: Settings, Data controls; Claude: Settings, Privacy), unpack the archive and pick its conversations.json. It is read here, and the agent gets only the chat you add.')}
      </p>
      <label>
        conversations.json
        <input type="file" accept=".json,application/json" onChange={(event) => event.target.files?.[0] !== undefined && void read(event.target.files[0])} />
      </label>
      {problem !== undefined && (
        <p role="alert" className="error">
          {problem}
        </p>
      )}
      {chats !== undefined && (
        <label>
          {t('Conversation')}
          <select
            value=""
            onChange={(event) => {
              const chat = chats[Number(event.target.value)];
              if (chat !== undefined) p.onAdd(contextOf(chat));
            }}
          >
            <option value="">{t('Pick one to add it after the task')}</option>
            {chats.map((chat, index) => (
              <option key={index} value={index}>
                {chat.title} · {chat.source} · {chat.updated.slice(0, 10)}
              </option>
            ))}
          </select>
        </label>
      )}
    </details>
  );
}
