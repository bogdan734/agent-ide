import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain } from 'electron';
import { createCockpit } from '../../core/cockpit';
import { fetchRegistry } from '../../core/registry';
import { parseWorkspace } from '../../core/runner';
import { createTerminals } from '../../core/terminals';
import { registerIpc } from './ipc';
import { fileTrustStore } from './trust';
import { windowOptions } from './window';

// scripts/build-app.mjs puts the page in out/renderer, next to the out/main this file is bundled into.
const PAGE = fileURLToPath(new URL('../renderer/index.html', import.meta.url));

const ipc = registerIpc(
  ipcMain,
  (workspace) => createCockpit({ workspace: parseWorkspace(workspace) }),
  fileTrustStore(join(app.getPath('userData'), 'trusted-workspaces.json')),
  PAGE,
  () => fetchRegistry(),
  createTerminals(),
);

async function openWindow(): Promise<void> {
  const window = new BrowserWindow(windowOptions());
  // No remote content: the page never opens a window and never leaves its own file.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  await window.loadFile(PAGE);
}

let stopping = false;
app.on('before-quit', (event) => {
  if (stopping) return;
  stopping = true;
  event.preventDefault(); // stop the agents first, then quit for real
  ipc
    .close()
    .catch((error: unknown) => console.error('stopping the agents failed:', error))
    .finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());

app.whenReady().then(openWindow).catch((error: unknown) => {
  console.error(error);
  app.exit(1);
});
