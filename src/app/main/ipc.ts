import type { Cockpit, LaneView } from '../../core/cockpit';
import { IPC_CHANNELS, type CockpitApi, type OpenResult } from '../shared/ipc';
import { latestPerKey } from './coalesce';
import type { TrustStore } from './trust';

// A streaming agent changes its lane many times a second and every change is a whole snapshot: the page gets at most this many a second per lane.
const CHANGE_INTERVAL_MS = 50;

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
 * `openCockpit`, which only reads: it keeps it only if `trust` knows the config it found, or the page brings the
 * fingerprint of that very config as approved by the person, and from then on forwards its changes to the page that
 * opened it. `close` is for the app to call on quit.
 */
export function registerIpc(
  ipcMain: IpcMainLike,
  openCockpit: (workspace: string) => Promise<Cockpit>,
  trust: TrustStore,
): { close(): Promise<void> } {
  let cockpit: Cockpit | undefined;
  let stopForwarding: (() => void) | undefined;
  let opening = false;

  const current = (): Cockpit => {
    if (cockpit === undefined) throw new Error('no workspace is open');
    return cockpit;
  };

  ipcMain.handle(IPC_CHANNELS.open, async ({ sender }, workspace, approved): Promise<OpenResult> => {
    if (typeof workspace !== 'string') throw new Error('open needs a workspace: an absolute path or an ssh:// url');
    if (approved !== undefined && typeof approved !== 'string') throw new Error('open takes the fingerprint of the approved config as a string');
    if (cockpit !== undefined || opening) throw new Error('a workspace is already open in this run');
    opening = true;
    try {
      const opened = await openCockpit(workspace);
      const config = opened.config();
      let trusted = false;
      try {
        trusted = trust.has(workspace, config.fingerprint);
        if (!trusted && approved === config.fingerprint) {
          trust.add(workspace, config.fingerprint);
          trusted = true;
        }
      } finally {
        if (!trusted) await opened.close(); // nothing has run yet: the person decides first, or the trust list is broken
      }
      if (!trusted) return { trusted: false, config };
      // The cockpit rethrows a listener's error into the main process, so a closed window must not reach `send`.
      const changes = latestPerKey<LaneView>(CHANGE_INTERVAL_MS, (_id, view) => {
        if (!sender.isDestroyed()) sender.send(IPC_CHANNELS.onChange, view);
      });
      const unsubscribe = opened.onChange((view) => changes.push(view.id, view));
      stopForwarding = () => {
        unsubscribe();
        changes.stop();
      };
      cockpit = opened;
      return { trusted: true, config };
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
