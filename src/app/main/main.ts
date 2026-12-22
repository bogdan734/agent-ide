import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import { createCockpit, type Cockpit } from '../../core/cockpit';
import { detectAgents, type Detected } from '../../core/detect';
import { fetchRegistry } from '../../core/registry';
import { createRunner, parseWorkspace } from '../../core/runner';
import type { Runner, WorkspaceSpec } from '../../core/runner-types';
import { createTerminals } from '../../core/terminals';
import { IPC_CHANNELS } from '../shared/ipc';
import { registerIpc } from './ipc';
import { menuTemplate } from './menu';
import { fileNotes } from './note-store';
import { fileRecents } from './recents';
import { fileSettings, type SettingsStore } from './settings';
import { shellVariables } from './shell-env';
import { fileTrustStore } from './trust';
import { captureRegion } from './screenshot';
import { opensInBrowser, windowOptions } from './window';
import { speak, spokenBy } from '../shared/text';

// scripts/build-app.mjs puts the page in out/renderer, next to the out/main this file is bundled into.
const PAGE = fileURLToPath(new URL('../renderer/index.html', import.meta.url));
const BRIDGE = fileURLToPath(new URL('../claude-cli-acp/main.mjs', import.meta.url));

// opened from Finder, the app has a bare environment: the agents need the shell's PATH, and the keys their blocks name
const login = app.isPackaged && process.platform === 'darwin' ? shellVariables(process.env.SHELL || '/bin/zsh') : undefined;
if (login?.PATH !== undefined) process.env.PATH = login.PATH;

const stored = fileRecents(join(app.getPath('userData'), 'recent-workspaces.json'));
const saved = fileSettings(join(app.getPath('userData'), 'settings.json'));
/** The menu and the system dialogs speak what the window does. A broken settings file is reported by the window, which reads it too. */
const speakAsChosen = () => {
  try {
    speak(spokenBy(saved.get().language, app.getPreferredSystemLanguages()[0] ?? 'en'));
  } catch (error) {
    console.error('reading the language failed:', error);
  }
};
const buildMenu = () =>
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(menuTemplate({ recents: stored.list(), send: (command) => BrowserWindow.getAllWindows()[0]?.webContents.send(IPC_CHANNELS.onMenu, command) })),
  );
const recents = {
  list: () => stored.list(),
  add: (workspace: string) => {
    stored.add(workspace);
    buildMenu(); // Open Recent
  },
};
const settings: SettingsStore = {
  get: saved.get,
  set: (patch) => {
    const next = saved.set(patch);
    if (patch.language !== undefined) {
      speakAsChosen();
      buildMenu(); // in the new language
    }
    return next;
  },
};
async function pickFolder(title: string): Promise<string | undefined> {
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const options = { title, properties: ['openDirectory' as const, 'createDirectory' as const] };
  const picked = window === undefined ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(window, options);
  return picked.canceled ? undefined : picked.filePaths[0];
}

async function screenshot(): Promise<Uint8Array | undefined> {
  app.hide(); // the window is not what the person wants a picture of
  try {
    return await captureRegion();
  } finally {
    app.show();
    app.focus({ steal: true });
  }
}

// only the keys an agent names are taken from the shell, and only for that agent
const variables = (name: string) => process.env[name] || login?.[name];
// Claude Code's bridge is a file of this app: an agent on a server cannot run it
const detectOn = (spec: WorkspaceSpec) => (runner: Runner) => detectAgents(runner, { bridge: spec.kind === 'local' ? BRIDGE : undefined, variables });

function openCockpit(workspace: string): Promise<Cockpit> {
  const spec = parseWorkspace(workspace);
  return createCockpit({ workspace: spec, variables, detect: async (runner) => (await detectOn(spec)(runner)).agents });
}

/** What is signed in where the workspace is; on this machine before one is open. */
async function detect(workspace: string | undefined): Promise<Detected> {
  const spec = parseWorkspace(workspace ?? homedir());
  const runner = createRunner(spec);
  try {
    return await detectOn(spec)(runner);
  } finally {
    await runner.close();
  }
}

const ipc = registerIpc(
  ipcMain,
  openCockpit,
  fileTrustStore(join(app.getPath('userData'), 'trusted-workspaces.json')),
  PAGE,
  () => fetchRegistry(),
  createTerminals(),
  { pickFolder, projects: join(app.getPath('home'), 'agent-ide-projects'), screenshot, dictate: () => Menu.sendActionToFirstResponder('startDictation:'), recents, settings, notes: fileNotes(join(app.getPath('userData'), 'notes.json')), detect },
);

async function openWindow(): Promise<void> {
  const window = new BrowserWindow(windowOptions());
  // No remote content: the page never opens a window and never leaves its own file. A web link opens in the browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (opensInBrowser(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  await window.loadFile(PAGE);
}

// one app: a second start (the desktop icon again) only brings the window forward
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => {
  const [window] = BrowserWindow.getAllWindows();
  if (window?.isMinimized()) window.restore();
  window?.focus();
});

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

app.whenReady().then(() => {
  // run from the source folder, the Dock would show Electron's icon
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(fileURLToPath(new URL('../../assets/icon.png', import.meta.url)));
  speakAsChosen();
  buildMenu();
  return openWindow();
}).catch((error: unknown) => {
  console.error(error);
  app.exit(1);
});
