import type { Note } from '../../core/notes';
import type { FolderView } from '../main/folders';
import type { Settings } from '../main/settings';
import type { QuestionAnswer, Chat } from '../../core/agent-session';
import type { Cockpit, LaneView } from '../../core/cockpit';
import type { ConfigSummary } from '../../core/config';
import type { Account } from '../../core/detect';
import type { ReadResult, TreeEntry } from '../../core/files';
import type { GateResult } from '../../core/gate';
import type { MergeResult } from '../../core/merge';
import type { QueuedMessage } from '../../core/queue';
import type { Registry } from '../../core/registry';
import type { Preset, Role, RoleAssignment } from '../../core/roles';
import type { PlanTask, RunView } from '../../core/run';
import type { TerminalEvent, TerminalSize } from '../../core/terminals';
import type { FileChange } from '../../core/worktrees';

export type { AgentEvent, Chat, PermissionEvent, QuestionAnswer, QuestionEvent, QuestionField } from '../../core/agent-session';
export type { LaneState, LaneView } from '../../core/cockpit';
export type { Note } from '../../core/notes';
export type { FolderView } from '../main/folders';
export type { Settings } from '../main/settings';
export type { Language } from './text';
export type { ConfigSummary } from '../../core/config';
export type { Account } from '../../core/detect';
export { dollars } from '../../core/cost';
export type { CostView, Uncounted } from '../../core/cost';
export type { ReadResult, TreeEntry } from '../../core/files';
export type { GateResult } from '../../core/gate';
export type { Overlap } from '../../core/leases';
export type { MergeResult } from '../../core/merge';
export type { QueuedMessage } from '../../core/queue';
export type { Registry, RegistryAgent } from '../../core/registry';
export type { Preset, Role, RoleAssignment } from '../../core/roles';
export type { PlanTask, RunState, RunStep, RunView } from '../../core/run';
export type { TerminalEvent, TerminalSize } from '../../core/terminals';
export type { FileChange } from '../../core/worktrees';

export type StartLaneRequest = Parameters<Cockpit['startLane']>[0];
export type OpenLaneRequest = Parameters<Cockpit['openLane']>[0];

/** `override` names the agent for a role by id; every role it leaves out is chosen by the cockpit's rules (`suggestRoles` shows which). */
export type StartRunRequest = { id: string; prompt: string; preset: Preset; override?: Partial<Record<Role, string>>; maxRounds?: number; maxUsd?: number };

/** `trusted: false` means nothing was opened: `config` is what the workspace's `.cockpit.yml` would run, for the person to judge. */
export type AccountsView = { accounts: Account[]; config?: ConfigSummary };
export type OpenResult = { trusted: boolean; config: ConfigSummary };

/**
 * What the page gets as `window.cockpit`: the `Cockpit` calls over IPC, so each one is async, plus `open`. A call
 * that fails rejects with the cockpit's message. There is no `close`: the main process stops the agents on quit.
 */
export interface CockpitApi {
  /**
   * An absolute path or an `ssh://[user@]host[:port]/path` url. One workspace per run; a failed open can be retried.
   * A workspace opens only when its config is trusted: either it was before, or `approved` is the `fingerprint` of
   * the config the person has just seen and agreed to. Otherwise the result says `trusted: false` and nothing is open.
   */
  open(workspace: string, approved?: string): Promise<OpenResult>;
  /**
   * The workspace this run has open, if any. A page that loads again while one is open (a reload) asks this instead
   * of opening one: the agents keep running in the main process, and the page picks them up with `lanes()`.
   */
  workspace(): Promise<{ workspace: string; config: ConfigSummary } | undefined>;
  lanes(): Promise<LaneView[]>;
  /** Called with a fresh snapshot whenever a lane changes. Returns the unsubscribe function. */
  onChange(callback: (view: LaneView) => void): () => void;
  startLane(request: StartLaneRequest): Promise<void>;
  /** The earlier chats of an agent, for a new lane to continue one. */
  chats(agent: string): Promise<Chat[]>;
  openLane(request: OpenLaneRequest): Promise<void>;
  /**
   * Puts a message into the queue: for a chat (`laneId`), sent as soon as that chat is free, or, without one, a task of
   * its own that starts as soon as a place is free. Resolves once it is queued, not once it is done.
   */
  send(text: string, laneId?: string): Promise<void>;
  /** The messages that have not started yet, in the order they were sent. */
  queued(): Promise<QueuedMessage[]>;
  /** Takes out a message that has not started. */
  unqueue(id: string): Promise<void>;
  /** Called with all that is waiting whenever it changes. Returns the unsubscribe function. */
  onQueue(callback: (waiting: QueuedMessage[]) => void): () => void;
  /** Puts an image into the repository's `.cockpit/attachments`, for a task to name; gives its path. */
  attach(image: Uint8Array): Promise<string>;
  /** Has the person select a part of their screen and attaches it; undefined when they cancel. */
  screenshot(): Promise<string | undefined>;
  /** Starts the system's dictation in the field that has the cursor. */
  dictate(): Promise<void>;
  answerPermission(laneId: string, requestId: string, optionId: string | 'cancel'): Promise<void>;
  answerQuestion(laneId: string, requestId: string, answer: QuestionAnswer | 'decline'): Promise<void>;
  review(laneId: string): Promise<FileChange[]>;
  summarize(laneId: string): Promise<string>;
  /** The person's notes on a lane's files, not yet sent. */
  notes(laneId: string): Promise<Note[]>;
  addNote(note: Omit<Note, 'id'>): Promise<void>;
  removeNote(id: string): Promise<void>;
  /** Sends a lane's notes to its agent as one prompt; resolves when the turn ends. */
  sendNotes(laneId: string): Promise<void>;
  fileAt(laneId: string, path: string, side: 'base' | 'lane'): Promise<string>;
  /** The files of a lane's worktree, or of the repository without a lane, marked with what differs from the base. */
  tree(laneId?: string): Promise<TreeEntry[]>;
  readFile(laneId: string | undefined, path: string): Promise<ReadResult>;
  /** Over the content that was read (`sha`); in a lane only while it is idle. Rejects when the file changed on disk. */
  writeFile(laneId: string | undefined, path: string, text: string, sha: string): Promise<{ sha: string }>;
  runGate(laneId: string): Promise<GateResult>;
  merge(laneId: string): Promise<MergeResult>;
  /** Gates a chat's work and lands it on the base, and keeps the chat for the next message. */
  apply(laneId: string): Promise<MergeResult>;
  reject(laneId: string): Promise<void>;
  /** Who would do which role in a preset, and why: what a run would use. Rejects when the preset cannot be filled (no agents; `free` without a local one). */
  suggestRoles(preset: Preset, override?: Partial<Record<Role, string>>): Promise<RoleAssignment>;
  /** Settles when the run ends, however long that takes: watch `onRunChange`. Rejects at once when the run cannot start. */
  startRun(request: StartRunRequest): Promise<void>;
  /** The plan the person approved, edited or not, or `'reject'` to end the run. */
  approvePlan(runId: string, plan: PlanTask[] | 'reject'): Promise<void>;
  /** Stops the run's lanes that are working; lanes that are idle stay. */
  abortRun(runId: string): Promise<void>;
  /** A new budget, above what the run has spent, for a run that waits in `awaiting-budget`. */
  continueRun(runId: string, maxUsd: number): Promise<void>;
  runs(): Promise<RunView[]>;
  /** Called with a fresh snapshot whenever a run changes. Returns the unsubscribe function. */
  onRunChange(callback: (view: RunView) => void): () => void;
  /**
   * The agents the ACP project lists, and the entries that could not be used. The one call that reaches the network by
   * itself: the page may not connect anywhere, so the main process fetches. It needs no workspace.
   */
  registryAgents(): Promise<Registry>;
  /** A shell in a pseudo-terminal: in a lane's worktree, in the repository, or at home before a workspace is open. */
  openTerminal(laneId: string | undefined, size: TerminalSize): Promise<string>;
  writeTerminal(id: string, data: string): Promise<void>;
  resizeTerminal(id: string, size: TerminalSize): Promise<void>;
  closeTerminal(id: string): Promise<void>;
  /** Called with what each terminal prints, and once with how it ended. Returns the unsubscribe function. */
  onTerminal(callback: (event: TerminalEvent) => void): () => void;
  settings(): Promise<Settings>;
  /** Changes the app's switches and gives them all back; bypass reaches the open workspace at once. */
  setSettings(patch: Partial<Settings>): Promise<Settings>;
  /** The system's folder dialog; undefined when it is cancelled. */
  pickFolder(): Promise<string | undefined>;
  /** The workspaces opened last, newest first. */
  recent(): Promise<string[]>;
  /** The host names of ~/.ssh/config. */
  sshHosts(): Promise<string[]>;
  /** Asks where to, then clones; undefined when the dialog is cancelled, else the new folder. */
  clone(url: string): Promise<string | undefined>;
  /** What a folder is before it opens: a repository, set up, and what a setup would use. */
  inspect(workspace: string): Promise<FolderView>;
  /** Starts a git repository in a folder that has none; the fingerprint is there when it has no `.cockpit.yml`. */
  initialise(workspace: string): Promise<{ fingerprint?: string }>;
  /** Makes a folder with a repository for a task that has no project yet, under agent-ide-projects in the home folder. */
  newProject(task: string): Promise<{ workspace: string; fingerprint?: string }>;
  /**
   * What is signed in where the workspace is, or on this machine without one. An open workspace without a
   * `.cockpit.yml` takes the agents found, and its `config` comes back.
   */
  accounts(): Promise<AccountsView>;
  /** Stops the agents and terminals and leaves the workspace; its lanes stay in the repository. */
  closeWorkspace(): Promise<void>;
  /** Called with what the menu bar was asked. Returns the unsubscribe function. */
  onMenu(callback: (command: MenuCommand) => void): () => void;
}

/** An entry of the menu bar the page carries out; `workspace` goes with `openRecent`. */
export type MenuAction = 'openFolder' | 'closeFolder' | 'newLane' | 'newRun' | 'accounts' | 'addAgent' | 'commands' | 'goToFile' | 'showFiles' | 'toggleSidebar' | 'toggleChanges' | 'toggleTerminal';
export type MenuCommand = { action: MenuAction } | { action: 'openRecent'; workspace: string };

/**
 * The allowlist: one channel per api call, and `onChange` and `onRunChange` are the ones the main process sends on. The main process
 * registers exactly these, so any other channel the page tries is refused by Electron itself.
 */
export const IPC_CHANNELS = {
  open: 'cockpit:open',
  workspace: 'cockpit:workspace',
  lanes: 'cockpit:lanes',
  onChange: 'cockpit:change',
  startLane: 'cockpit:startLane',
  chats: 'cockpit:chats',
  openLane: 'cockpit:openLane',
  send: 'cockpit:send',
  queued: 'cockpit:queued',
  unqueue: 'cockpit:unqueue',
  onQueue: 'cockpit:queue',
  attach: 'cockpit:attach',
  screenshot: 'cockpit:screenshot',
  dictate: 'cockpit:dictate',
  answerPermission: 'cockpit:answerPermission',
  answerQuestion: 'cockpit:answerQuestion',
  review: 'cockpit:review',
  summarize: 'cockpit:summarize',
  notes: 'cockpit:notes',
  addNote: 'cockpit:addNote',
  removeNote: 'cockpit:removeNote',
  sendNotes: 'cockpit:sendNotes',
  fileAt: 'cockpit:fileAt',
  tree: 'cockpit:tree',
  readFile: 'cockpit:readFile',
  writeFile: 'cockpit:writeFile',
  runGate: 'cockpit:runGate',
  merge: 'cockpit:merge',
  apply: 'cockpit:apply',
  reject: 'cockpit:reject',
  suggestRoles: 'cockpit:suggestRoles',
  startRun: 'cockpit:startRun',
  approvePlan: 'cockpit:approvePlan',
  abortRun: 'cockpit:abortRun',
  continueRun: 'cockpit:continueRun',
  runs: 'cockpit:runs',
  onRunChange: 'cockpit:runChange',
  registryAgents: 'cockpit:registryAgents',
  openTerminal: 'cockpit:openTerminal',
  writeTerminal: 'cockpit:writeTerminal',
  resizeTerminal: 'cockpit:resizeTerminal',
  closeTerminal: 'cockpit:closeTerminal',
  onTerminal: 'cockpit:terminal',
  settings: 'cockpit:settings',
  setSettings: 'cockpit:setSettings',
  pickFolder: 'cockpit:pickFolder',
  recent: 'cockpit:recent',
  sshHosts: 'cockpit:sshHosts',
  clone: 'cockpit:clone',
  inspect: 'cockpit:inspect',
  initialise: 'cockpit:initialise',
  newProject: 'cockpit:newProject',
  accounts: 'cockpit:accounts',
  closeWorkspace: 'cockpit:closeWorkspace',
  onMenu: 'cockpit:menu',
} as const satisfies Record<keyof CockpitApi, string>;
