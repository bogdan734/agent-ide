import type { Cockpit, LaneView } from '../../core/cockpit';
import { IPC_CHANNELS, type CockpitApi } from '../shared/ipc';

/** The page that sent a call; changes go back to it. */
type Sender = { send(channel: string, view: LaneView): void; isDestroyed(): boolean };

/** The part of Electron's `IpcMain` this file uses, so a test can stand in for it. */
export type IpcMainLike = {
  handle(channel: string, listener: (event: { sender: Sender }, ...args: unknown[]) => unknown): void;
};

type Call = Exclude<keyof CockpitApi, 'open' | 'onChange'>;
type Calls = {
  [K in Call]: (
    cockpit: Cockpit,
    ...args: Parameters<CockpitApi[K]>
  ) => Awaited<ReturnType<CockpitApi[K]>> | Promise<Awaited<ReturnType<CockpitApi[K]>>>;
};

// Typed against the api, so a call that drifts from `CockpitApi` does not compile. `close` is left out on purpose.
const calls: Calls = {
  lanes: (cockpit) => cockpit.lanes(),
  startLane: (cockpit, request) => cockpit.startLane(request),
  prompt: (cockpit, laneId, text) => cockpit.prompt(laneId, text),
  answerPermission: (cockpit, laneId, requestId, optionId) => cockpit.answerPermission(laneId, requestId, optionId),
  review: (cockpit, laneId) => cockpit.review(laneId),
  fileAt: (cockpit, laneId, path, side) => cockpit.fileAt(laneId, path, side),
  runGate: (cockpit, laneId) => cockpit.runGate(laneId),
  merge: (cockpit, laneId) => cockpit.merge(laneId),
  reject: (cockpit, laneId) => cockpit.reject(laneId),
};

/**
 * Registers every channel in `IPC_CHANNELS` that the page invokes, and no other. `open` builds the cockpit with
 * `openCockpit` and from then on forwards its changes to the page that opened it. `close` is for the app to call on quit.
 */
export function registerIpc(
  ipcMain: IpcMainLike,
  openCockpit: (workspace: string) => Promise<Cockpit>,
): { close(): Promise<void> } {
  let cockpit: Cockpit | undefined;
  let stopForwarding: (() => void) | undefined;
  let opening = false;

  const current = (): Cockpit => {
    if (cockpit === undefined) throw new Error('no workspace is open');
    return cockpit;
  };

  ipcMain.handle(IPC_CHANNELS.open, async ({ sender }, workspace) => {
    if (typeof workspace !== 'string') throw new Error('open needs a workspace: an absolute path or an ssh:// url');
    if (cockpit !== undefined || opening) throw new Error('a workspace is already open in this run');
    opening = true;
    try {
      const opened = await openCockpit(workspace);
      // The cockpit rethrows a listener's error into the main process, so a closed window must not reach `send`.
      stopForwarding = opened.onChange((view) => {
        if (!sender.isDestroyed()) sender.send(IPC_CHANNELS.onChange, view);
      });
      cockpit = opened;
    } finally {
      opening = false;
    }
  });

  for (const name of Object.keys(calls) as Call[]) {
    // The page's arguments are not trusted: the cockpit validates ids and states and rejects what it cannot use.
    const call = calls[name] as (cockpit: Cockpit, ...args: unknown[]) => unknown;
    ipcMain.handle(IPC_CHANNELS[name], (_event, ...args) => call(current(), ...args));
  }

  return {
    async close() {
      stopForwarding?.();
      stopForwarding = undefined;
      const open = cockpit;
      cockpit = undefined;
      await open?.close();
    },
  };
}
