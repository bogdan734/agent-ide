import { useState, type KeyboardEvent } from 'react';
import { t } from '../shared/text';

export type PaletteItem = { label: string; run(): void };

const SHOWN = 50;

/** The list that commands and files are picked from by typing words of their names, as in Cursor and VS Code. */
export function Palette(p: { label: string; items: PaletteItem[] | undefined; onClose(): void }) {
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (p.items ?? []).filter((item) => words.every((word) => item.label.toLowerCase().includes(word))).slice(0, SHOWN);
  const pick = (item: PaletteItem | undefined) => {
    if (item === undefined) return;
    p.onClose();
    item.run();
  };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') p.onClose();
    else if (event.key === 'Enter') pick(found[at]);
    else if (event.key === 'ArrowDown') setAt((current) => Math.min(current + 1, found.length - 1));
    else if (event.key === 'ArrowUp') setAt((current) => Math.max(current - 1, 0));
    else return;
    event.preventDefault();
  };

  return (
    <div className="backdrop palette-backdrop" onMouseDown={(event) => event.target === event.currentTarget && p.onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label={p.label}>
        <input
          autoFocus
          aria-label={t('Search')}
          placeholder={p.label}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setAt(0);
          }}
          onKeyDown={onKey}
        />
        {p.items === undefined ? (
          <p className="muted">{t('Reading…')}</p>
        ) : (
          <ul role="listbox" aria-label={p.label}>
            {found.map((item, index) => (
              <li key={item.label} role="option" aria-selected={index === at} onMouseEnter={() => setAt(index)} onClick={() => pick(item)}>
                {item.label}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
