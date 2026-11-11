import { fileURLToPath } from 'node:url';
import type { BrowserWindowConstructorOptions } from 'electron';

/** The page reaches the app only through the preload bridge: no Node in the page, and the preload runs sandboxed. */
export function windowOptions(): BrowserWindowConstructorOptions {
  return {
    width: 1280,
    height: 800,
    title: 'agent-ide',
    webPreferences: {
      // scripts/build-app.mjs bundles the main process into out/main and the preload next to it in out/preload.
      preload: fileURLToPath(new URL('../preload/preload.cjs', import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
}
