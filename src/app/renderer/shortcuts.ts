import { useEffect } from 'react';

const MAC = /^Mac/.test(navigator.platform);
/** How the main modifier key reads on this machine. */
export const MOD = MAC ? '⌘' : 'Ctrl+';

type Actions = {
  newLane(): void;
  newRun(): void;
  toggleSidebar(): void;
  toggleChanges(): void;
  save(): void;
  showFiles(): void;
  toggleTerminal(): void;
  openFolder(): void;
  commands(): void;
  goToFile(): void;
};

function actionFor(event: KeyboardEvent, actions: Actions): (() => void) | undefined {
  switch (event.code) {
    case 'KeyN':
      return event.shiftKey ? actions.newRun : actions.newLane;
    case 'KeyB':
      return event.altKey ? actions.toggleChanges : actions.toggleSidebar;
    case 'KeyS':
      return event.shiftKey || event.altKey ? undefined : actions.save;
    case 'KeyE':
      return event.shiftKey ? actions.showFiles : undefined;
    case 'KeyO':
      return actions.openFolder;
    case 'KeyP':
      return event.shiftKey ? actions.commands : actions.goToFile;
    case 'KeyK':
      return actions.commands;
    default:
      return undefined;
  }
}

/** The keys of the window, as in Codex and VS Code: Cmd on a Mac, Ctrl elsewhere. `blocked` while a dialog waits for an answer. */
export function useShortcuts(actions: Actions, blocked: boolean): void {
  useEffect(() => {
    if (blocked) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.code === 'Backquote') {
        event.preventDefault();
        actions.toggleTerminal();
        return;
      }
      // Ctrl on a Mac edits text (Ctrl+B moves back a letter), so only Cmd counts there.
      if (event.repeat || !(event.metaKey || (!MAC && event.ctrlKey))) return;
      const action = actionFor(event, actions);
      if (action === undefined) return;
      event.preventDefault();
      action();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [actions, blocked]);
}
