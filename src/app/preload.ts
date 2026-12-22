import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { IPC_CHANNELS, type CockpitApi, type LaneView, type MenuCommand, type QueuedMessage, type RunView, type TerminalEvent } from './shared/ipc';

// `CockpitApi` types each call for the page; the main process answers with what the cockpit returned.
const call =
  (name: Exclude<keyof CockpitApi, 'onChange' | 'onRunChange' | 'onQueue' | 'onTerminal' | 'onMenu'>) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(IPC_CHANNELS[name], ...args);

// The ipc event stays here: it names the sender, and the page has no business with it.
const subscribe =
  <T>(channel: string) =>
  (callback: (view: T) => void) => {
    const listener = (_event: unknown, view: T): void => callback(view);
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  };

const api: CockpitApi = {
  open: call('open'),
  workspace: call('workspace'),
  lanes: call('lanes'),
  startLane: call('startLane'),
  chats: call('chats'),
  openLane: call('openLane'),
  send: call('send'),
  queued: call('queued'),
  unqueue: call('unqueue'),
  onQueue: subscribe<QueuedMessage[]>(IPC_CHANNELS.onQueue),
  answerPermission: call('answerPermission'),
  answerQuestion: call('answerQuestion'),
  review: call('review'),
  summarize: call('summarize'),
  attach: call('attach'),
  screenshot: call('screenshot'),
  dictate: call('dictate'),
  notes: call('notes'),
  addNote: call('addNote'),
  removeNote: call('removeNote'),
  sendNotes: call('sendNotes'),
  fileAt: call('fileAt'),
  tree: call('tree'),
  readFile: call('readFile'),
  writeFile: call('writeFile'),
  runGate: call('runGate'),
  merge: call('merge'),
  apply: call('apply'),
  reject: call('reject'),
  suggestRoles: call('suggestRoles'),
  startRun: call('startRun'),
  approvePlan: call('approvePlan'),
  abortRun: call('abortRun'),
  continueRun: call('continueRun'),
  runs: call('runs'),
  registryAgents: call('registryAgents'),
  openTerminal: call('openTerminal'),
  writeTerminal: call('writeTerminal'),
  resizeTerminal: call('resizeTerminal'),
  closeTerminal: call('closeTerminal'),
  onChange: subscribe<LaneView>(IPC_CHANNELS.onChange),
  onRunChange: subscribe<RunView>(IPC_CHANNELS.onRunChange),
  onTerminal: subscribe<TerminalEvent>(IPC_CHANNELS.onTerminal),
  settings: call('settings'),
  setSettings: call('setSettings'),
  pickFolder: call('pickFolder'),
  recent: call('recent'),
  sshHosts: call('sshHosts'),
  clone: call('clone'),
  inspect: call('inspect'),
  initialise: call('initialise'),
  newProject: call('newProject'),
  accounts: call('accounts'),
  closeWorkspace: call('closeWorkspace'),
  onMenu: subscribe<MenuCommand>(IPC_CHANNELS.onMenu),
};

contextBridge.exposeInMainWorld('cockpit', api);
// only here can a File dropped onto the page say where it is
contextBridge.exposeInMainWorld('dropped', { pathOf: (file: File) => webUtils.getPathForFile(file) });
