import { fileURLToPath } from 'node:url';
import type { BrowserWindowConstructorOptions } from 'electron';

/** The page reaches the app only through the preload bridge: no Node in the page, and the preload runs sandboxed. */
export function windowOptions(): BrowserWindowConstructorOptions {
  return {
    width: 1280,
    height: 800,
    title: 'agent-ide',
    // as Cursor and VS Code on a Mac: the window's own header is the title bar
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    backgroundColor: '#18181a',
    webPreferences: {
      // scripts/build-app.mjs bundles the main process into out/main and the preload next to it in out/preload.
      preload: fileURLToPath(new URL('../preload/preload.cjs', import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
}
