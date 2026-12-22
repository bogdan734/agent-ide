import { t } from '../shared/text';

export function StatusBar(p: { workspace: string; branch?: string; running: number; waiting: number }) {
  return (
    <footer className="status-bar">
      {p.branch !== undefined && <span>⎇ {p.branch}</span>}
      <span className="status-path">{p.workspace}</span>
      <span className="status-gap" />
      <span>{t('{n} running', { n: p.running })}</span>
      <span data-alert={p.waiting > 0}>{t('{n} waiting', { n: p.waiting })}</span>
    </footer>
  );
}
