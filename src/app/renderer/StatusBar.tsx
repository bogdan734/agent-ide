export function StatusBar(p: { workspace: string; branch?: string; running: number; waiting: number; bypass: boolean; onBypass(): void; autoApply: boolean; onAutoApply(): void; terminalShown: boolean; onTerminal(): void }) {
  return (
    <footer className="status-bar">
      {p.branch !== undefined && <span>⎇ {p.branch}</span>}
      <span className="status-path">{p.workspace}</span>
      <span className="status-gap" />
      <button type="button" aria-pressed={p.autoApply} title="Put every finished chat that passes its check into the project" onClick={p.onAutoApply}>
        Auto-apply
      </button>
      <button type="button" className="bypass" aria-pressed={p.bypass} title="Every agent runs commands and edits files without asking. A lane is not a sandbox: a command can reach anything your account can." onClick={p.onBypass}>
        Bypass
      </button>
      <button type="button" aria-pressed={p.terminalShown} aria-keyshortcuts="Control+`" onClick={p.onTerminal}>
        Terminal
      </button>
      <span>{p.running} running</span>
      <span data-alert={p.waiting > 0}>{p.waiting} waiting</span>
    </footer>
  );
}
