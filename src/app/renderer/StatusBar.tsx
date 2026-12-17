export function StatusBar(p: { workspace: string; branch?: string; running: number; waiting: number; terminalShown: boolean; onTerminal(): void }) {
  return (
    <footer className="status-bar">
      {p.branch !== undefined && <span>⎇ {p.branch}</span>}
      <span className="status-path">{p.workspace}</span>
      <span className="status-gap" />
      <button type="button" aria-pressed={p.terminalShown} aria-keyshortcuts="Control+`" onClick={p.onTerminal}>
        Terminal
      </button>
      <span>{p.running} running</span>
      <span data-alert={p.waiting > 0}>{p.waiting} waiting</span>
    </footer>
  );
}
