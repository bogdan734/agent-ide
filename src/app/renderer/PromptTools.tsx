import { useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import type { CockpitApi } from '../shared/ipc';
import { messageOf } from './message';
import { t } from '../shared/text';

export type PromptApi = Pick<CockpitApi, 'attach' | 'screenshot' | 'dictate'>;

/**
 * What a task box takes besides typing: a pasted or dropped image and, on a Mac, a part of the screen and dictation.
 * An image is attached to the repository, and the text names it by its path on a line of its own.
 */
export function usePromptTools(api: PromptApi | undefined, write: (change: (text: string) => string) => void) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [failed, setFailed] = useState<string>();

  const name = async (path: Promise<string | undefined>) => {
    try {
      const made = await path;
      setFailed(undefined);
      if (made !== undefined) write((text) => `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}Image: ${made}\n`);
    } catch (error) {
      setFailed(messageOf(error));
    }
  };
  const take = (event: { preventDefault(): void }, files: Iterable<File>) => {
    const images = [...files].filter((file) => file.type.startsWith('image/'));
    if (api === undefined || images.length === 0) return;
    event.preventDefault();
    for (const image of images) void name(image.arrayBuffer().then((bytes) => api.attach(new Uint8Array(bytes))));
  };

  return {
    failed,
    props: {
      ref: box,
      onPaste: (event: ClipboardEvent) => take(event, event.clipboardData.files),
      onDragOver: (event: DragEvent) => {
        if (event.dataTransfer.types?.includes('Files')) event.preventDefault(); // else no drop arrives
      },
      onDrop: (event: DragEvent) => take(event, event.dataTransfer.files),
    },
    buttons: api === undefined || !/^Mac/.test(navigator.platform) ? null : (
      <>
        <button
          type="button"
          className="tool"
          aria-label={t('Dictate')}
          title={t('Dictate (macOS dictation)')}
          onClick={() => {
            box.current?.focus(); // dictation writes where the cursor is
            void api.dictate();
          }}
        >
          <Icon d="M8 1.8a2 2 0 0 0-2 2v3.9a2 2 0 0 0 4 0V3.8a2 2 0 0 0-2-2ZM3.8 7.4a4.2 4.2 0 0 0 8.4 0M8 11.6v2.6" />
        </button>
        <button type="button" className="tool" aria-label={t('Add a screenshot')} title={t('Select a part of the screen for the agent')} onClick={() => void name(api.screenshot())}>
          <Icon d="M2 5V3.5A1.5 1.5 0 0 1 3.5 2H5M11 2h1.5A1.5 1.5 0 0 1 14 3.5V5M14 11v1.5a1.5 1.5 0 0 1-1.5 1.5H11M5 14H3.5A1.5 1.5 0 0 1 2 12.5V11M5.5 8h5M8 5.5v5" />
        </button>
      </>
    ),
  };
}

function Icon(p: { d: string }) {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <path d={p.d} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
