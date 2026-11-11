import type { QuestionAnswer } from '../../core/agent-session';
import type { Cockpit, LaneView } from '../../core/cockpit';
import type { ConfigSummary } from '../../core/config';
import type { GateResult } from '../../core/gate';
import type { MergeResult } from '../../core/merge';
import type { FileChange } from '../../core/worktrees';

export type { AgentEvent, PermissionEvent, QuestionAnswer, QuestionEvent, QuestionField } from '../../core/agent-session';
export type { LaneState, LaneView } from '../../core/cockpit';
export type { ConfigSummary } from '../../core/config';
export type { GateResult } from '../../core/gate';
export type { Overlap } from '../../core/leases';
export type { MergeResult } from '../../core/merge';
export type { FileChange } from '../../core/worktrees';

export type StartLaneRequest = Parameters<Cockpit['startLane']>[0];

/** `trusted: false` means nothing was opened: `config` is what the workspace's `.cockpit.yml` would run, for the person to judge. */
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
  prompt(laneId: string, text: string): Promise<void>;
  answerPermission(laneId: string, requestId: string, optionId: string | 'cancel'): Promise<void>;
  answerQuestion(laneId: string, requestId: string, answer: QuestionAnswer | 'decline'): Promise<void>;
  review(laneId: string): Promise<FileChange[]>;
  fileAt(laneId: string, path: string, side: 'base' | 'lane'): Promise<string>;
  runGate(laneId: string): Promise<GateResult>;
  merge(laneId: string): Promise<MergeResult>;
  reject(laneId: string): Promise<void>;
}

/**
 * The allowlist: one channel per api call, and `onChange` is the one the main process sends on. The main process
 * registers exactly these, so any other channel the page tries is refused by Electron itself.
 */
export const IPC_CHANNELS = {
  open: 'cockpit:open',
  workspace: 'cockpit:workspace',
  lanes: 'cockpit:lanes',
  onChange: 'cockpit:change',
  startLane: 'cockpit:startLane',
  prompt: 'cockpit:prompt',
  answerPermission: 'cockpit:answerPermission',
  answerQuestion: 'cockpit:answerQuestion',
  review: 'cockpit:review',
  fileAt: 'cockpit:fileAt',
  runGate: 'cockpit:runGate',
  merge: 'cockpit:merge',
  reject: 'cockpit:reject',
} as const satisfies Record<keyof CockpitApi, string>;
