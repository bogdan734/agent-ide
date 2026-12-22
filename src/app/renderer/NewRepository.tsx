import type { FolderView } from '../shared/ipc';
import { folderName } from './places';

/** A folder with no git yet: opening it starts one and commits what is there, which is worth a click. */
export function NewRepository(p: { folder: FolderView; busy: boolean; onOpen(): void; onBack(): void }) {
  const name = folderName(p.folder.workspace);
  return (
    <section className="folder-setup" aria-label={`Open ${name}`}>
      <h2>Open {name}?</h2>
      <p className="muted">
        This folder is not a git repository yet: opening it starts one and commits what is in it, without node_modules and files that look like secrets. Each agent works on its own branch.
      </p>
      <p className="muted">
        Edits an agent makes in its own copy need no confirmation; commands still ask.
        {p.folder.check !== 'true' && (
          <>
            {' '}
            Work is checked with <code>{p.folder.check}</code> before it is applied. That runs the project's own scripts: open only a project you trust.
          </>
        )}
      </p>
      <div className="actions">
        <button type="button" className="primary" disabled={p.busy} onClick={p.onOpen}>
          Open
        </button>
        <button type="button" onClick={p.onBack}>
          Back
        </button>
      </div>
    </section>
  );
}
