import type { Shell, TerminalScreen } from './useTerminals';
import { XtermView } from './XtermView';
import { t } from '../shared/text';

/** The terminal under the stage: the shell of the place on screen. It runs on whether the panel is shown or not. */
export function TerminalPanel(p: {
  title: string;
  shell?: Shell;
  attach(id: string, screen: TerminalScreen): () => void;
  onInput(id: string, data: string): void;
  onResize(id: string, size: { cols: number; rows: number }): void;
  onRestart(): void;
  onHide(): void;
}) {
  const { shell } = p;
  return (
    <section className="terminal-panel" aria-label={t('Terminal')}>
      <header>
        <strong>{t('Terminal')}</strong>
        <span className="muted">{p.title}</span>
        {shell?.exit !== undefined && <span className="muted">{t('ended with {code}', { code: shell.exit })}</span>}
        {(shell?.exit !== undefined || shell?.problem !== undefined) && (
          <button type="button" onClick={p.onRestart}>
            {t('New shell')}
          </button>
        )}
        <button type="button" className="hide" aria-label={t('Hide terminal')} onClick={p.onHide}>
          ×
        </button>
      </header>
      {shell?.problem !== undefined && (
        <p role="alert" className="error banner">
          {shell.problem}
        </p>
      )}
      {shell?.id !== undefined && <XtermView key={shell.id} id={shell.id} attach={p.attach} onInput={p.onInput} onResize={p.onResize} />}
    </section>
  );
}
