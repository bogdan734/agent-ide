import { useState, type FormEvent } from 'react';

export function OpenWorkspace(p: { busy: boolean; onOpen(workspace: string): void }) {
  const [workspace, setWorkspace] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    p.onOpen(workspace.trim());
  };
  return (
    <form className="open" onSubmit={submit}>
      <h1>agent-ide</h1>
      <label>
        Workspace
        <input
          autoFocus
          value={workspace}
          placeholder="/path/to/repo or ssh://user@host/path/to/repo"
          onChange={(event) => setWorkspace(event.target.value)}
        />
      </label>
      <button type="submit" className="primary" disabled={p.busy || workspace.trim() === ''}>
        Open
      </button>
    </form>
  );
}
