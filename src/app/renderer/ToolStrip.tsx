import { t } from '../shared/text';

const ICONS = {
  Chats: 'M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z',
  Explorer: 'M2 4h4l1.5 1.5H14V12H2z',
  Terminal: 'M2.5 3h11v10h-11zM5 6l2 2-2 2M8.5 10.5H11',
};

/** The narrow bar of the window's left edge, as in Rider: a button per panel that can be put away. */
export function ToolStrip(p: { onChats(): void; onExplorer(): void; terminalShown: boolean; onTerminal(): void }) {
  const button = (name: keyof typeof ICONS, onClick: () => void, extra: { 'aria-pressed'?: boolean; 'aria-keyshortcuts'?: string } = {}) => (
    <button type="button" aria-label={t(name)} title={t(name)} onClick={onClick} {...extra}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d={ICONS[name]} />
      </svg>
    </button>
  );
  return (
    <nav className="tool-strip" aria-label={t('Panels')}>
      {button('Chats', p.onChats)}
      {button('Explorer', p.onExplorer, { 'aria-keyshortcuts': 'Meta+Shift+E' })}
      <span className="status-gap" />
      {button('Terminal', p.onTerminal, { 'aria-pressed': p.terminalShown, 'aria-keyshortcuts': 'Control+`' })}
    </nav>
  );
}
