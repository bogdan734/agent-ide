import { useState, type FormEvent } from 'react';
import { CodeEditor } from './CodeEditor';
import { FileIcon } from './FileIcon';
import { dirty, type Tab } from './useEditorTabs';
import { speaking, t } from '../shared/text';

const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** The row of open files; while the chat on screen has changes, the first one leads back to them. */
export function EditorTabs(p: { tabs: Tab[]; active?: string; changes?: number; onSelect(key: string | undefined): void; onClose(key: string): void }) {
  const [closing, setClosing] = useState<string>();
  return (
    <div className="editor-tabs" role="tablist" aria-label={t('Open')}>
      {p.changes !== undefined && (
        <button type="button" role="tab" aria-selected={p.active === undefined} onClick={() => p.onSelect(undefined)}>
          {t('Changes')} {p.changes}
        </button>
      )}
      {p.tabs.map((tab) => (
        <span key={tab.key} className="editor-tab">
          <button type="button" role="tab" aria-selected={tab.key === p.active} title={tab.path} onClick={() => p.onSelect(tab.key)}>
            <FileIcon name={tab.path} />
            {fileName(tab.path)}
            {tab.laneId !== undefined && <span className="chip">{tab.laneId}</span>}
            {dirty(tab) && <span title={t('Unsaved changes')}> ●</span>}
          </button>
          {closing === tab.key ? (
            <button
              type="button"
              className="danger"
              onClick={() => {
                setClosing(undefined);
                p.onClose(tab.key);
              }}
            >
              {t('Discard changes')}
            </button>
          ) : (
            <button type="button" aria-label={t('Close {path}', { path: tab.path })} onClick={() => (dirty(tab) ? setClosing(tab.key) : p.onClose(tab.key))}>
              ×
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

export function EditorPane(p: {
  tab: Tab;
  hidden: boolean;
  locked?: string;
  onChange(text: string): void;
  onReload(): void;
  onOverwrite(): void;
  onNote?(line: number, quote: string, text: string): void;
}) {
  const { tab } = p;
  // the cursor's line, which a note is pinned to; the first line until the cursor moves
  const [cursor, setCursor] = useState<{ line: number; quote: string }>();
  const at = cursor ?? { line: 1, quote: tab.text?.split(/\r?\n/)[0] ?? '' };
  const [note, setNote] = useState<string>();
  const keep = (event: FormEvent) => {
    event.preventDefault();
    if (note === undefined || note.trim() === '') return;
    p.onNote?.(at.line, at.quote, note.trim());
    setNote(undefined);
  };
  return (
    <section className="editor" aria-label={tab.path} hidden={p.hidden}>
      {p.locked !== undefined && <p className="warn banner">{p.locked}</p>}
      {tab.truncated === true && <p className="warn banner">{t('Only the start of this large file is shown; it is read-only.')}</p>}
      {tab.problem !== undefined && (
        <div role="alert" className="error banner">
          {tab.problem}
          {tab.conflict === true && (
            <span className="actions">
              <button type="button" onClick={p.onReload}>
                {t('Reload')}
              </button>
              <button type="button" className="danger" onClick={p.onOverwrite}>
                {t('Overwrite')}
              </button>
            </span>
          )}
        </div>
      )}
      {tab.binaryBytes !== undefined ? (
        <p className="empty">{t('A binary file of {n} bytes: not shown.', { n: tab.binaryBytes.toLocaleString(speaking() === 'ru' ? 'ru-RU' : 'en-US') })}</p>
      ) : tab.text === undefined ? (
        tab.problem === undefined && <p className="empty">{t('Reading…')}</p>
      ) : (
        <CodeEditor path={tab.path} text={tab.text} readOnly={p.locked !== undefined || tab.truncated === true} onChange={p.onChange} onCursor={(line, quote) => setCursor({ line, quote })} />
      )}
      {p.onNote !== undefined && tab.text !== undefined && (
        <form className="note-bar" onSubmit={keep}>
          {note === undefined ? (
            <button type="button" onClick={() => setNote('')}>
              {t('Note on line {line}', { line: at.line })}
            </button>
          ) : (
            <>
              <input autoFocus aria-label={t('Note for the agent on line {line}', { line: at.line })} value={note} onChange={(event) => setNote(event.target.value)} onKeyDown={(event) => event.key === 'Escape' && setNote(undefined)} />
              <button type="submit" className="primary">
                {t('Keep note')}
              </button>
            </>
          )}
        </form>
      )}
    </section>
  );
}
