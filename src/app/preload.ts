import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS, type CockpitApi, type LaneView } from './shared/ipc';

// `CockpitApi` types each call for the page; the main process answers with what the cockpit returned.
const call =
  (name: Exclude<keyof CockpitApi, 'onChange'>) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(IPC_CHANNELS[name], ...args);

const api: CockpitApi = {
  open: call('open'),
  workspace: call('workspace'),
  lanes: call('lanes'),
  startLane: call('startLane'),
  prompt: call('prompt'),
  answerPermission: call('answerPermission'),
  answerQuestion: call('answerQuestion'),
  review: call('review'),
  fileAt: call('fileAt'),
  runGate: call('runGate'),
  merge: call('merge'),
  reject: call('reject'),
  onChange(callback) {
    // The ipc event stays here: it names the sender, and the page has no business with it.
    const listener = (_event: unknown, view: LaneView): void => callback(view);
    ipcRenderer.on(IPC_CHANNELS.onChange, listener);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.onChange, listener);
    };
  },
};

contextBridge.exposeInMainWorld('cockpit', api);
