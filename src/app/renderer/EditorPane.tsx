import { useState } from 'react';
import { CodeEditor } from './CodeEditor';
import { dirty, type Tab } from './useEditorTabs';

const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** The row of open files above the stage; the first one leads back to the chat. */
export function EditorTabs(p: { tabs: Tab[]; active?: string; onSelect(key: string | undefined): void; onClose(key: string): void }) {
  const [closing, setClosing] = useState<string>();
  return (
    <div className="editor-tabs" role="tablist" aria-label="Open">
      <button type="button" role="tab" aria-selected={p.active === undefined} onClick={() => p.onSelect(undefined)}>
        Chat
      </button>
      {p.tabs.map((tab) => (
        <span key={tab.key} className="editor-tab">
          <button type="button" role="tab" aria-selected={tab.key === p.active} title={tab.path} onClick={() => p.onSelect(tab.key)}>
            {fileName(tab.path)}
            {tab.laneId !== undefined && <span className="chip">{tab.laneId}</span>}
            {dirty(tab) && <span title="Unsaved changes"> ●</span>}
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
              Discard changes
            </button>
          ) : (
            <button type="button" aria-label={`Close ${tab.path}`} onClick={() => (dirty(tab) ? setClosing(tab.key) : p.onClose(tab.key))}>
              ×
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

export function EditorPane(p: { tab: Tab; hidden: boolean; locked?: string; onChange(text: string): void; onReload(): void; onOverwrite(): void }) {
  const { tab } = p;
  return (
    <section className="editor" aria-label={tab.path} hidden={p.hidden}>
      {p.locked !== undefined && <p className="warn banner">{p.locked}</p>}
      {tab.truncated === true && <p className="warn banner">Only the start of this large file is shown; it is read-only.</p>}
      {tab.problem !== undefined && (
        <div role="alert" className="error banner">
          {tab.problem}
          {tab.conflict === true && (
            <span className="actions">
              <button type="button" onClick={p.onReload}>
                Reload
              </button>
              <button type="button" className="danger" onClick={p.onOverwrite}>
                Overwrite
              </button>
            </span>
          )}
        </div>
      )}
      {tab.binaryBytes !== undefined ? (
        <p className="empty">A binary file of {tab.binaryBytes.toLocaleString('en-US')} bytes: not shown.</p>
      ) : tab.text === undefined ? (
        tab.problem === undefined && <p className="empty">Reading…</p>
      ) : (
        <CodeEditor path={tab.path} text={tab.text} readOnly={p.locked !== undefined || tab.truncated === true} onChange={p.onChange} />
      )}
    </section>
  );
}
