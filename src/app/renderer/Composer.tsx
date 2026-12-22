import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { usePromptTools, type PromptApi } from './PromptTools';
import { t } from '../shared/text';

/** The box a message to a chat is written in: Enter sends it, Shift+Enter is a new line. */
export function Composer(p: { live: boolean; placeholder: string; focus?: boolean; tools?: PromptApi; onSend(text: string): void }) {
  const [text, setText] = useState('');
  const tools = usePromptTools(p.live ? p.tools : undefined, setText);
  const sendable = p.live && text.trim() !== '';

  const send = () => {
    if (!sendable) return;
    p.onSend(text.trim());
    setText('');
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send();
  };
  // Enter sends, as in Codex; not while an input method is still composing a word
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  };

  return (
    <form className="composer" onSubmit={submit}>
      <textarea
        {...tools.props}
        autoFocus={p.focus}
        aria-label={t('Follow-up')}
        placeholder={p.placeholder}
        rows={3}
        value={text}
        disabled={!p.live}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKey}
      />
      <div className="composer-bar">
        <span className="muted hint">{t('Enter to send, Shift+Enter for a new line')}</span>
        <span className="tools">{tools.buttons}</span>
        <button type="submit" className="send" aria-label={t('Send')} disabled={!sendable}>
          ↑
        </button>
      </div>
      {tools.failed !== undefined && <small className="warn">{tools.failed}</small>}
    </form>
  );
}
