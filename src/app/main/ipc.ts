import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Cockpit, LaneView } from '../../core/cockpit';
import type { ConfigSummary } from '../../core/config';
import { createQueue, type MessageQueue, type QueuedMessage } from '../../core/queue';
import type { Registry } from '../../core/registry';
import { assignRoles } from '../../core/roles';
import type { RunView } from '../../core/run';
import type { TerminalEvent, Terminals, TerminalSize } from '../../core/terminals';
import { IPC_CHANNELS, type CockpitApi, type OpenResult, type AccountsView } from '../shared/ipc';
import { latestPerKey } from './coalesce';
import { sendNotes, type Note, type NoteStore } from '../../core/notes';
import { cloneInto, initialiseWorkspace, inspectWorkspace, newProject, sshHosts } from './folders';
import type { Recents } from './recents';
import type { Settings, SettingsStore } from './settings';
import type { Detected } from '../../core/detect';
import type { TrustStore } from './trust';
import { t } from '../shared/text';

// A streaming agent changes its lane many times a second and every change is a whole snapshot: the page gets at most this many a second per lane.
const CHANGE_INTERVAL_MS = 50;
// How many tasks of the queue run at once: each is an agent at work, on this machine or the server.
const PARALLEL_TASKS = 3;

/** The page that sent a call; changes go back to it. */
type Sender = { send(channel: string, payload: LaneView | RunView | TerminalEvent | QueuedMessage[]): void; isDestroyed(): boolean };

/** The frame a call came from, as Electron reports it; null when that frame is gone. */
type Frame = { url: string; parent: unknown };

/** The part of Electron's `IpcMain` this file uses, so a test can stand in for it. */
export type IpcMainLike = {
  handle(channel: string, listener: (event: { sender: Sender; senderFrame: Frame | null }, ...args: unknown[]) => unknown): void;
};

/** Only the app's own page, as the top frame of its window, may call: no other page the window shows, and no frame inside this one. */
function fromAppPage(frame: Frame | null, pagePath: string): boolean {
  if (frame === null || frame.parent !== null) return false;
  try {
    return fileURLToPath(frame.url) === pagePath; // a path, so how the url is escaped does not matter; a hash or query is ignored
  } catch {
    return false; // not a file url
  }
}

type TerminalCall = 'openTerminal' | 'writeTerminal' | 'resizeTerminal' | 'closeTerminal' | 'onTerminal';
/** The calls that need no open workspace: the app's own. */
type AppCall = 'settings' | 'setSettings' | 'pickFolder' | 'recent' | 'sshHosts' | 'clone' | 'inspect' | 'initialise' | 'newProject' | 'accounts' | 'closeWorkspace' | 'onMenu' | 'screenshot' | 'dictate';
type NoteCall = 'notes' | 'addNote' | 'removeNote' | 'sendNotes';
type QueueCall = 'send' | 'queued' | 'unqueue' | 'onQueue';
type Call = Exclude<keyof CockpitApi, 'open' | 'workspace' | 'registryAgents' | 'onChange' | 'onRunChange' | TerminalCall | AppCall | NoteCall | QueueCall>;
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
  chats: (cockpit, agent) => cockpit.chats(agent),
  openLane: (cockpit, request) => cockpit.openLane(request),
  attach: (cockpit, image) => cockpit.attach(image),
  answerPermission: (cockpit, laneId, requestId, optionId) => cockpit.answerPermission(laneId, requestId, optionId),
  answerQuestion: (cockpit, laneId, requestId, answer) => cockpit.answerQuestion(laneId, requestId, answer),
  review: (cockpit, laneId) => cockpit.review(laneId),
  summarize: (cockpit, laneId) => cockpit.summarize(laneId),
  fileAt: (cockpit, laneId, path, side) => cockpit.fileAt(laneId, path, side),
  tree: (cockpit, laneId) => cockpit.tree(laneId),
  readFile: (cockpit, laneId, path) => cockpit.readFile(laneId, path),
  writeFile: (cockpit, laneId, path, text, sha) => cockpit.writeFile(laneId, path, text, sha),
  runGate: (cockpit, laneId) => cockpit.runGate(laneId),
  merge: (cockpit, laneId) => cockpit.merge(laneId),
  apply: (cockpit, laneId) => cockpit.apply(laneId),
  reject: (cockpit, laneId) => cockpit.reject(laneId),
  suggestRoles: (cockpit, preset, override) => assignRoles(cockpit.agents(), { preset, override }),
  startRun: (cockpit, { override, ...request }) => cockpit.runs.start({ ...request, roles: assignRoles(cockpit.agents(), { preset: request.preset, override, prompt: request.prompt }) }),
  approvePlan: (cockpit, runId, plan) => cockpit.runs.approvePlan(runId, plan),
  abortRun: (cockpit, runId) => cockpit.runs.abort(runId),
  continueRun: (cockpit, runId, maxUsd) => cockpit.runs.continue(runId, maxUsd),
  runs: (cockpit) => cockpit.runs.runs(),
};

/**
 * Registers every channel in `IPC_CHANNELS` that the page invokes, and no other, and answers only the page at
 * `pagePath`: a call from any other frame is refused before it reaches anything. `open` builds the cockpit with
 * `openCockpit`, which only reads: it keeps it only if `trust` knows the config it found, or the page brings the
 * fingerprint of that very config as approved by the person, and from then on forwards its changes to the page that
 * opened it. `loadRegistry` answers `registryAgents`, which needs no workspace. `close` is for the app to call on quit.
 */
export function registerIpc(
  ipcMain: IpcMainLike,
  openCockpit: (workspace: string) => Promise<Cockpit>,
  trust: TrustStore,
  pagePath: string,
  loadRegistry: () => Promise<Registry>,
  terminals: Terminals,
  app: {
    pickFolder(title: string): Promise<string | undefined>;
    /** Where the folders of new projects are made. */
    projects: string;
    screenshot(): Promise<Uint8Array | undefined>;
    dictate(): void;
    recents: Recents;
    settings: SettingsStore;
    notes(workspace: string): NoteStore & { add(note: Omit<Note, 'id'>): void };
    /** What is signed in where a workspace is; on this machine without one. */
    detect(workspace: string | undefined): Promise<Detected>;
  },
): { close(): Promise<void> } {
  const handle: IpcMainLike['handle'] = (channel, listener) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (!fromAppPage(event.senderFrame, pagePath)) {
        throw new Error(`refused ${channel}: it came from ${event.senderFrame === null ? 'no frame' : event.senderFrame.url}, not from the app page`);
      }
      return listener(event, ...args);
    });
  let cockpit: Cockpit | undefined;
  let openedWorkspace: { workspace: string; config: ConfigSummary } | undefined; // what a page that loads again is told
  let stopForwarding: (() => void) | undefined;
  let queue: MessageQueue | undefined;
  let opening = false;

  const current = (): Cockpit => {
    if (cockpit === undefined) throw new Error('no workspace is open');
    return cockpit;
  };

  handle(IPC_CHANNELS.open, async ({ sender }, workspace, approved): Promise<OpenResult> => {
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
      const forward = <T extends LaneView | RunView>(channel: string, subscribe: (callback: (view: T) => void) => () => void): (() => void) => {
        const changes = latestPerKey<T>(CHANGE_INTERVAL_MS, (_id, view) => {
          if (!sender.isDestroyed()) sender.send(channel, view);
        });
        const unsubscribe = subscribe((view) => changes.push(view.id, view));
        return () => {
          unsubscribe();
          changes.stop();
        };
      };
      const stopLanes = forward(IPC_CHANNELS.onChange, (callback) => opened.onChange(callback));
      const stopRuns = forward(IPC_CHANNELS.onRunChange, (callback) => opened.runs.onChange(callback));
      queue = createQueue(opened, { parallel: PARALLEL_TASKS, autoApply: () => app.settings.get().autoApply });
      queue.onChange((waiting) => {
        if (!sender.isDestroyed()) sender.send(IPC_CHANNELS.onQueue, waiting);
      });
      stopForwarding = () => {
        stopLanes();
        stopRuns();
      };
      opened.setBypass(app.settings.get().bypass);
      cockpit = opened;
      openedWorkspace = { workspace, config };
      app.recents.add(workspace);
      return { trusted: true, config };
    } finally {
      opening = false;
    }
  });

  // What a terminal prints goes to the page that opened it, until the shell ends.
  const owners = new Map<string, Sender>();
  terminals.onEvent((event) => {
    const owner = owners.get(event.id);
    if (owner !== undefined && !owner.isDestroyed()) owner.send(IPC_CHANNELS.onTerminal, event);
    if ('exit' in event) owners.delete(event.id);
  });
  const text = (value: unknown, what: string): string => {
    if (typeof value !== 'string') throw new Error(`${what} must be text`);
    return value;
  };
  handle(IPC_CHANNELS.openTerminal, ({ sender }, laneId, size) => {
    const lane = laneId === undefined ? undefined : text(laneId, 'the lane');
    // before a workspace is open: the home folder, to sign in to GitHub and clone from there
    const command = cockpit === undefined && lane === undefined ? { argv: [process.env.SHELL || '/bin/sh', '-l'], cwd: homedir() } : current().shell(lane);
    const id = terminals.open(command, size as TerminalSize);
    owners.set(id, sender);
    return id;
  });
  handle(IPC_CHANNELS.writeTerminal, (_event, id, data) => terminals.write(text(id, 'the terminal'), text(data, 'input')));
  handle(IPC_CHANNELS.resizeTerminal, (_event, id, size) => terminals.resize(text(id, 'the terminal'), size as TerminalSize));
  handle(IPC_CHANNELS.closeTerminal, (_event, id) => terminals.close(text(id, 'the terminal')));

  const leave = async (): Promise<void> => {
    terminals.closeAll();
    stopForwarding?.();
    stopForwarding = undefined;
    queue?.close();
    queue = undefined;
    const open = cockpit;
    cockpit = undefined;
    openedWorkspace = undefined;
    await open?.close();
  };
  handle(IPC_CHANNELS.settings, () => app.settings.get());
  handle(IPC_CHANNELS.setSettings, (_event, patch) => {
    const next = app.settings.set(patch as Partial<Settings>);
    cockpit?.setBypass(next.bypass);
    return next;
  });
  handle(IPC_CHANNELS.pickFolder, () => app.pickFolder(t('Open folder')));
  handle(IPC_CHANNELS.recent, () => app.recents.list());
  handle(IPC_CHANNELS.sshHosts, () => sshHosts());
  handle(IPC_CHANNELS.inspect, (_event, workspace) => inspectWorkspace(text(workspace, 'the workspace')));
  handle(IPC_CHANNELS.initialise, (_event, workspace) => initialiseWorkspace(text(workspace, 'the workspace')));
  handle(IPC_CHANNELS.newProject, (_event, task) => newProject(app.projects, text(task, 'the task')));
  // a sign-in done since the folder was opened shows up here: the open workspace gets its agent at once
  handle(IPC_CHANNELS.accounts, async (): Promise<AccountsView> => {
    const opened = openedWorkspace;
    const found = await app.detect(opened?.workspace);
    if (cockpit === undefined || opened === undefined || opened !== openedWorkspace) return { accounts: found.accounts };
    const ids = () => current().agents().map((agent) => agent.id).join();
    const before = ids();
    cockpit.useAgents(found.agents);
    if (ids() !== before) queue?.retry();
    openedWorkspace = { workspace: opened.workspace, config: cockpit.config() };
    return { accounts: found.accounts, config: openedWorkspace.config };
  });
  handle(IPC_CHANNELS.clone, async (_event, url) => {
    const address = text(url, 'the repository');
    const parent = await app.pickFolder(t('Clone into'));
    return parent === undefined ? undefined : cloneInto(address, parent);
  });
  handle(IPC_CHANNELS.closeWorkspace, leave);
  handle(IPC_CHANNELS.dictate, () => app.dictate());
  handle(IPC_CHANNELS.screenshot, async () => {
    const open = current(); // before the screen is taken: a picture with nowhere to go is not asked for
    const image = await app.screenshot();
    return image === undefined ? undefined : open.attach(image);
  });

  const notes = () => {
    if (openedWorkspace === undefined) throw new Error('no workspace is open');
    return app.notes(openedWorkspace.workspace);
  };
  handle(IPC_CHANNELS.notes, (_event, laneId) => notes().list().filter((note) => note.lane === laneId));
  handle(IPC_CHANNELS.addNote, (_event, note) => {
    const store = notes();
    const { lane, file, line, quote, text: words } = (note ?? {}) as Partial<Note>;
    if (typeof line !== 'number' || !Number.isInteger(line) || line < 1) throw new Error('the line must be a line number');
    store.add({ lane: text(lane, 'the lane'), file: text(file, 'the file'), line, quote: text(quote, 'the noted line'), text: text(words, 'the note') });
  });
  handle(IPC_CHANNELS.removeNote, (_event, id) => notes().remove(text(id, 'the note')));
  handle(IPC_CHANNELS.sendNotes, (_event, laneId) => sendNotes(current(), notes(), text(laneId, 'the lane')));

  const queued = (): MessageQueue => {
    if (queue === undefined) throw new Error('no workspace is open');
    return queue;
  };
  handle(IPC_CHANNELS.send, (_event, words, laneId) => queued().add(text(words, 'the message'), laneId === undefined ? undefined : text(laneId, 'the chat')));
  handle(IPC_CHANNELS.queued, () => queued().waiting());
  handle(IPC_CHANNELS.unqueue, (_event, id) => queued().remove(text(id, 'the message')));

  handle(IPC_CHANNELS.workspace, () => openedWorkspace);
  handle(IPC_CHANNELS.registryAgents, () => loadRegistry());

  for (const name of Object.keys(calls) as Call[]) {
    // The page's arguments are not trusted: the cockpit validates ids and states and rejects what it cannot use.
    const call = calls[name] as (cockpit: Cockpit, ...args: unknown[]) => unknown;
    handle(IPC_CHANNELS[name], (_event, ...args) => call(current(), ...args));
  }

  return { close: leave };
}
