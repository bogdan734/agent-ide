import { useEffect } from 'react';

const MAC = /^Mac/.test(navigator.platform);
/** How the main modifier key reads on this machine. */
export const MOD = MAC ? '⌘' : 'Ctrl+';

type Actions = { newLane(): void; newRun(): void; toggleSidebar(): void; toggleChanges(): void };

/** The keys of the window, as in Codex and VS Code: Cmd on a Mac, Ctrl elsewhere. `blocked` while a dialog waits for an answer. */
export function useShortcuts(actions: Actions, blocked: boolean): void {
  useEffect(() => {
    if (blocked) return;
    const onKey = (event: KeyboardEvent) => {
      // Ctrl on a Mac edits text (Ctrl+B moves back a letter), so only Cmd counts there.
      if (event.repeat || !(event.metaKey || (!MAC && event.ctrlKey))) return;
      const action =
        event.code === 'KeyN'
          ? event.shiftKey
            ? actions.newRun
            : actions.newLane
          : event.code === 'KeyB'
            ? event.altKey
              ? actions.toggleChanges
              : actions.toggleSidebar
            : undefined;
      if (action === undefined) return;
      event.preventDefault();
      action();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [actions, blocked]);
}
