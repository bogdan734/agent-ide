import { createHash } from 'node:crypto';
import { saveImage } from './attach';
import { listAgentChats, startAgentSession, type AgentEvent, type AgentSession, type AgentSpec, type Chat, type PermissionEvent, type QuestionAnswer, type QuestionEvent, type TurnUsage, type Variables } from './agent-session';
import { loadConfig, summarize, type CockpitConfig, type ConfigSummary, type Detect } from './config';
import { listTree, readText, writeText, type ReadResult, type TreeEntry } from './files';
import { laneCost, type CostView } from './cost';
import { runGate, type GateResult } from './gate';
import { gitOut, runGit } from './git';
import { LeaseTable, type Overlap } from './leases';
import { mergeLane, rebaseOntoBase, type MergeResult } from './merge';
import { withRepoLock } from './repo-lock';
import { assignRoles } from './roles';
import { clip, createRunEngine, type RunEngine } from './run';
import { createRunner, type ShellCommand } from './runner';
import type { Runner, WorkspaceSpec } from './runner-types';
import { serial } from './serial';
import { createWorktreeManager, type FileChange, type Lane, type WorktreeManager } from './worktrees';

export type LaneState =
  | 'starting'
  | 'running'
  | 'awaiting-permission'
  | 'awaiting-answer'
  | 'review'
  | 'gating'
  | 'gate-ok'
  | 'gate-failed'
  | 'merged'
  | 'rejected'
  | 'failed';

/** Plain JSON, a snapshot: never mutate it. */
export type LaneView = {
  id: string;
  /** Absent for a lane a person works by hand, in its terminal. */
  agent?: string;
  /** The lane's first prompt: its task, and the source of its commit message. After a restart only its first line, up to 200 characters. */
  prompt: string;
  state: LaneState;
  branch: string;
  claims: string[];
  overlaps: Overlap[];
  pendingPermission?: PermissionEvent;
  pendingQuestion?: QuestionEvent;
  /** A lane that continues an earlier chat: its log begins with that chat's history, then this lane's task. */
  resumed?: true;
  /** The base has all the chat did, and the chat goes on: its next message starts from the base as it then is. */
  applied?: true;
  /** It is being landed, removed or caught up: it takes no message and no command until that is done. */
  busy?: true;
  /** A lane made by `consult`: its agent may read but every permission request is refused, and nothing it makes can land. It ends `rejected`. */
  readOnly?: true;
  /** The agent's transcript: message chunks are joined, a tool call shows its latest status, the last 500 entries are kept. */
  log: AgentEvent[];
  gate?: GateResult;
  /** Files the lane conflicts with its base in, found by the rebase that stopped on them: the lane is as it was before it. */
  conflicts?: string[];
  /** What the agent's turns on this lane spent, from the first turn that ended; kept in memory only, so a lane found again after a restart has none. */
  cost?: CostView;
  error?: string;
};

/**
 * Promises reject when the caller did something wrong (unknown lane, wrong state) or an operation could not
 * run; what the agent does shows in the lane's state and `error`, never as a rejection. `startLane` and
 * `prompt` settle when the turn ends, however long that takes: watch `onChange` meanwhile.
 */
export interface Cockpit {
  /** Runs a prompt through the roles of a preset on lanes of this cockpit. */
  readonly runs: RunEngine;
  /** What `.cockpit.yml` makes the cockpit run: for the person to see, and trust, before the first lane or gate. */
  config(): ConfigSummary;
  /** The agents `.cockpit.yml` names, in file order. */
  agents(): AgentSpec[];
  /** Agents found anew, after a sign-in: taken when the folder has no `.cockpit.yml`, left when it has one. */
  useAgents(agents: Record<string, AgentSpec>): void;
  lanes(): LaneView[];
  /** Called with a fresh snapshot whenever a lane changes. Returns the unsubscribe function. */
  onChange(cb: (view: LaneView) => void): () => void;
  /** Creates the lane's worktree and branch, starts its agent and runs the first prompt. */
  startLane(r: { id: string; agent: string; prompt: string; claims?: string[]; chat?: string }): Promise<void>;
  /** The earlier chats an agent kept for this repository, for a lane to continue one (`startLane`'s `chat`). */
  chats(agentId: string): Promise<Chat[]>;
  /** Creates a lane with no agent, in review: a person works in its worktree, then gates and merges it. `task` words the commit. */
  openLane(r: { id: string; task?: string; claims?: string[] }): Promise<void>;
  /**
   * Asks an agent one question and gives back the last thing it said. It runs in a throwaway read-only lane
   * (`LaneView.readOnly`): permission requests are refused for the person, and the lane's worktree and branch are
   * deleted when the turn ends, so nothing it did is kept. A question it asks still goes to the person. Rejects, after
   * the same clean-up, when the agent did not start or failed, with the reason, and when the lane was stopped meanwhile.
   */
  consult(r: { id: string; agent: string; prompt: string }): Promise<string>;
  /** A follow-up turn, from review, gate-ok or gate-failed; it discards the gate result and conflicts. */
  prompt(laneId: string, text: string): Promise<void>;
  /** Keeps an image in the repository's `.cockpit/attachments` for an agent to read; gives its path there. */
  attach(image: Uint8Array): Promise<string>;
  answerPermission(laneId: string, requestId: string, optionId: string | 'cancel'): void;
  /** Answers the agent's question, or `'decline'` it. Throws for an unknown question and for an answer that does not fit the form: the question stays open. */
  answerQuestion(laneId: string, requestId: string, answer: QuestionAnswer | 'decline'): void;
  review(laneId: string): Promise<FileChange[]>;
  /** A few lines on what the lane changed, from the worker agent in a read-only lane; kept until the change differs. */
  summarize(laneId: string): Promise<string>;
  fileAt(laneId: string, path: string, side: 'base' | 'lane'): Promise<string>;
  /** The person's login shell in a lane's worktree, or in the repository without a lane. */
  shell(laneId?: string): ShellCommand;
  /** The files of a lane's worktree, or of the repository itself without a lane, marked with what differs from where it left its base. */
  tree(laneId?: string): Promise<TreeEntry[]>;
  readFile(laneId: string | undefined, path: string): Promise<ReadResult>;
  /**
   * Saves a file the person edited over the content that was read (`sha`). In a lane only while it is idle, and its
   * gate verdict then no longer stands. Rejects when the file changed since it was read.
   */
  writeFile(laneId: string | undefined, path: string, text: string, sha: string): Promise<{ sha: string }>;
  /**
   * Commits the lane's work, rebases it onto the base and runs the gate on the result, so the verdict is about what a
   * merge would land. Rejects, without running the gate, when the rebase conflicts: the lane's `conflicts` lists the files.
   */
  runGate(laneId: string): Promise<GateResult>;
  /**
   * Needs gate-ok. Fast-forwards the base to the commit the gate saw; one merge at a time per repository, also across
   * cockpits. If the base moved or the lane changed since the gate, what would land is not what the gate saw, so the
   * lane is rebased and gated again first and lands only if that passes (`conflict` and `gate-failed` say it did not,
   * and the lane shows why).
   * A merged lane's agent stops and its worktree and branch are removed: the base has all of it. A merge that does
   * not land returns the lane to review and drops its gate result (a failed gate keeps its own): run the gate again.
   */
  merge(laneId: string): Promise<MergeResult>;
  /**
   * Lands a chat's work and keeps the chat: gates the lane if it has no passing gate, then lands it on the base as
   * `merge` does. The lane, its worktree and its agent stay for the next message. A red gate or a conflict lands nothing.
   */
  apply(laneId: string): Promise<MergeResult>;
  /** Stops the agent and deletes the lane's worktree and branch; its work is lost. */
  reject(laneId: string): Promise<void>;
  /**
   * With bypass on, every permission request of a lane that may change something is answered "allow once" for the person,
   * the waiting ones too. A request that offers no such answer still waits, and a read-only lane stays refused.
   */
  setBypass(on: boolean): void;
  /** Stops every agent; worktrees stay. */
  close(): Promise<void>;
}

type LaneRecord = {
  id: string;
  agent?: string;
  prompt: string;
  state: LaneState;
  lane: Lane;
  claims: string[];
  log: AgentEvent[];
  permissions: PermissionEvent[];
  questions: QuestionEvent[];
  gate?: GateResult;
  /** The lane commit the gate ran on. Read only in gate-ok, which every gate pass sets it for. */
  gatedHead?: string;
  conflicts?: string[];
  error?: string;
  session?: AgentSession;
  /** The earlier chat this lane continues. */
  chat?: string;
  /** The last summary, and the diff it was made of. */
  summary?: { of: string; text: string };
  readOnly: boolean;
  /** What each turn that ended spent: undefined where the agent gave no count or the turn did not end well. */
  turns: (TurnUsage | undefined)[];
  /** Being landed, removed or caught up. */
  busy: boolean;
  applied: boolean;
  /** What the next commit of the lane is called: the message that started the work in it. */
  subject: string;
  /** The agent was stopped on purpose: what it reports after that is not a failure. */
  retired: boolean;
};

const MAX_LOG = 500;
const SUMMARY_DIFF_CHARS = 40_000;
const SUBJECT_CHARS = 72;
const MAX_TASK = 200; // how much of a lane's first prompt is kept for after a restart
const MIN_GIT = [2, 38] as const;
const TURN_STATES: LaneState[] = ['running', 'awaiting-permission', 'awaiting-answer'];
const IDLE_STATES: LaneState[] = ['review', 'gate-ok', 'gate-failed'];
const REJECTABLE_STATES: LaneState[] = [...TURN_STATES, ...IDLE_STATES, 'failed'];
const LAND_ATTEMPTS = 3; // the first try, and one more after each gate pass that a moved base or a changed lane made necessary
const REFUSAL_TEXT: Record<Extract<MergeResult, { merged: false }>['reason'], string | undefined> = {
  conflict: undefined, // the lane shows the files
  'gate-failed': 'the base or the lane had changed since the gate passed, so it ran again before merging, and failed',
  'base-moved': 'the base branch moved while merging: try again',
  'lane-changed': 'the lane changed while merging: run the gate again',
  'dirty-base': 'the main worktree has uncommitted changes: commit or stash them first',
  'base-not-checked-out': 'the base branch is not checked out in the main worktree',
};

/** A path in the lane's worktree as the editor names it, from the lane's root; others stay as they are. */
function fromLaneRoot(path: string, laneId: string): string {
  const worktree = `/.cockpit/worktrees/${laneId}/`; // found by name: the agent may spell the folders above it differently
  const at = path.indexOf(worktree);
  return at < 0 ? path : path.slice(at + worktree.length);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function firstLine(text: string): string | undefined {
  return text.split('\n').map((line) => line.trim()).find((line) => line !== '');
}

/** A message's first line, cut at a word to what a commit subject holds. */
function subjectOf(message: string, laneId: string): string {
  const line = firstLine(message) ?? `lane ${laneId}`;
  if (line.length <= SUBJECT_CHARS) return line;
  const space = line.lastIndexOf(' ', SUBJECT_CHARS);
  return `${line.slice(0, space > 0 ? space : SUBJECT_CHARS).trimEnd()}…`;
}

function newRecord(o: Pick<LaneRecord, 'id' | 'agent' | 'prompt' | 'state' | 'lane'> & { claims: string[]; readOnly?: boolean }): LaneRecord {
  return { ...o, claims: [...o.claims], readOnly: o.readOnly ?? false, log: [], permissions: [], questions: [], turns: [], busy: false, applied: false, subject: subjectOf(o.prompt, o.id), retired: false };
}

/** What the agent said last in its turn: the final message, not its thoughts and not what it said before a tool call. */
function lastSaid(log: AgentEvent[]): string {
  for (let i = log.length - 1; i >= 0; i--) {
    const entry = log[i];
    if (entry?.type === 'message' && entry.kind === 'agent') return entry.text;
  }
  return '';
}

/** Joins message chunks, updates a tool call where it first appeared, and keeps the last MAX_LOG entries. */
function appendEvent(log: AgentEvent[], event: AgentEvent): AgentEvent[] {
  const last = log.at(-1);
  let next: AgentEvent[];
  // an agent's words arrive in pieces and are joined; two things the person sent stay two, and so do two notices
  if (event.type === 'message' && (event.kind === 'agent' || event.kind === 'thought') && last?.type === 'message' && last.kind === event.kind) {
    next = [...log.slice(0, -1), { ...last, text: last.text + event.text }];
  } else if (event.type === 'tool' && log.some((entry) => entry.type === 'tool' && entry.id === event.id)) {
    next = log.map((entry) => (entry.type === 'tool' && entry.id === event.id ? event : entry));
  } else {
    next = [...log, event];
  }
  return next.length > MAX_LOG ? next.slice(-MAX_LOG) : next;
}

class LaneController implements Cockpit {
  private readonly records = new Map<string, LaneRecord>();
  private readonly listeners = new Set<(view: LaneView) => void>();
  private readonly leases = new LeaseTable();
  private readonly queueMerge = serial();
  private closed = false;
  private bypass = false;
  readonly runs: RunEngine = createRunEngine(this);

  constructor(
    private readonly repoRoot: string,
    private readonly runner: Runner,
    private readonly ownsRunner: boolean,
    private readonly settings: CockpitConfig,
    private readonly worktrees: WorktreeManager,
    private readonly startSession: typeof startAgentSession,
    private readonly variables?: Variables,
  ) {}

  config(): ConfigSummary {
    return summarize(this.settings);
  }

  lanes(): LaneView[] {
    return [...this.records.values()].map((record) => this.view(record));
  }

  onChange(cb: (view: LaneView) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  agents(): AgentSpec[] {
    return Object.values(this.settings.agents).map((agent) => ({ ...agent }));
  }

  useAgents(agents: Record<string, AgentSpec>): void {
    if (this.settings.detected === true) this.settings.agents = agents;
  }

  async startLane(r: { id: string; agent: string; prompt: string; claims?: string[]; chat?: string }): Promise<void> {
    this.assertOpen();
    const record = await this.create(r, false);
    record.chat = r.chat;
    await this.drive(record, r.agent, r.prompt);
  }

  async chats(agentId: string): Promise<Chat[]> {
    this.assertOpen();
    return listAgentChats({ runner: this.runner, agent: this.specOf(agentId), cwd: this.repoRoot, variables: this.variables });
  }

  async openLane(r: { id: string; task?: string; claims?: string[] }): Promise<void> {
    this.assertOpen();
    const record = await this.create({ id: r.id, prompt: r.task ?? '', claims: r.claims }, false);
    this.update(record, { state: 'review' });
  }

  async consult(r: { id: string; agent: string; prompt: string }): Promise<string> {
    this.assertOpen();
    const record = await this.create(r, true);
    await this.drive(record, r.agent, r.prompt);
    if (record.retired) throw new Error(`the consultation with ${r.agent} was stopped`); // whoever stopped it removes the lane
    try {
      if (record.state !== 'review') throw new Error(record.error ?? `the consultation with ${r.agent} ended in state ${record.state}`);
      return lastSaid(record.log);
    } finally {
      await this.reject(r.id);
    }
  }

  async prompt(laneId: string, text: string): Promise<void> {
    this.assertOpen();
    const record = this.record(laneId);
    this.expectState(record, IDLE_STATES, 'prompt');
    if (record.applied) Object.assign(record, { applied: false, subject: subjectOf(text, record.id) });
    this.update(record, { state: 'running', gate: undefined, conflicts: undefined, error: undefined }); // one message at a time
    let session: AgentSession | undefined;
    try {
      await this.catchUp(record);
      session = record.session ?? (await this.resume(record));
    } catch (error) {
      this.update(record, { state: 'review' });
      throw error;
    }
    if (session === undefined) return;
    record.log = appendEvent(record.log, { type: 'message', kind: 'user', text });
    await this.runTurn(record, session, text);
  }

  async attach(image: Uint8Array): Promise<string> {
    this.assertOpen();
    return saveImage(this.runner, this.repoRoot, image);
  }

  /** Takes in the lanes an earlier run left in the repo: they come back in review, without their transcript or agent. */
  async adopt(): Promise<void> {
    for (const lane of await this.worktrees.list()) {
      const claims = lane.note?.claims ?? [];
      this.leases.claim(lane.id, claims);
      const task = lane.note?.task ?? '';
      this.records.set(lane.id, newRecord({ id: lane.id, agent: lane.note?.agent, prompt: task, state: 'review', lane, claims }));
    }
  }

  answerPermission(laneId: string, requestId: string, optionId: string | 'cancel'): void {
    const record = this.record(laneId);
    const request = record.permissions.find((p) => p.requestId === requestId);
    if (request === undefined) throw new Error(`lane ${laneId} has no pending permission request ${requestId}`);
    this.sessionOf(record).answerPermission(requestId, optionId); // throws for an unknown option: the request stays pending
    this.waitFor(record, { permissions: record.permissions.filter((p) => p !== request) });
  }

  answerQuestion(laneId: string, requestId: string, answer: QuestionAnswer | 'decline'): void {
    const record = this.record(laneId);
    const question = record.questions.find((q) => q.requestId === requestId);
    if (question === undefined) throw new Error(`lane ${laneId} has no pending question ${requestId}`);
    this.sessionOf(record).answerQuestion(requestId, answer); // throws for an answer that does not fit: the question stays open
    this.waitFor(record, { questions: record.questions.filter((q) => q !== question) });
  }

  setBypass(on: boolean): void {
    this.bypass = on;
    if (!on) return;
    for (const record of this.records.values()) {
      for (const request of record.permissions) {
        if (this.allowOnce(record, request)) this.waitFor(record, { permissions: record.permissions.filter((p) => p !== request) });
      }
    }
  }

  async review(laneId: string): Promise<FileChange[]> {
    this.assertOpen();
    return this.worktrees.diff(this.record(laneId).id);
  }

  async summarize(laneId: string): Promise<string> {
    this.assertOpen();
    const record = this.record(laneId);
    const changes = await this.worktrees.diff(record.id);
    if (changes.length === 0) throw new Error(`lane ${laneId} has changed nothing yet`);
    const diff = changes.map((change) => change.patch).join('\n');
    const of = createHash('sha256').update(diff).digest('hex');
    if (record.summary?.of === of) return record.summary.text;
    const said = lastSaid(record.log);
    const prompt = [
      'Summarize this change for the person who reviews it: what changed and why, and anything risky or unfinished. A few short lines, no preamble.',
      `Files: ${changes.map((change) => `${change.status} ${change.path}`).join(', ')}`,
      ...(said === '' ? [] : [`The agent ended with: ${clip(said, 2000)}`]),
      clip(diff, SUMMARY_DIFF_CHARS),
    ].join('\n\n');
    const worker = assignRoles(this.agents(), { preset: 'quick' }).roles.worker as string;
    const text = await this.consult({ id: `sum-${Date.now().toString(36)}`, agent: worker, prompt });
    record.summary = { of, text };
    return text;
  }

  async fileAt(laneId: string, path: string, side: 'base' | 'lane'): Promise<string> {
    this.assertOpen();
    return this.worktrees.fileAt(this.record(laneId).id, path, side);
  }

  shell(laneId?: string): ShellCommand {
    this.assertOpen();
    return this.runner.shell(laneId === undefined ? this.repoRoot : this.record(laneId).lane.path);
  }

  async tree(laneId?: string): Promise<TreeEntry[]> {
    this.assertOpen();
    if (laneId === undefined) return listTree(this.runner, this.repoRoot);
    const { lane } = this.record(laneId);
    return listTree(this.runner, lane.path, lane.base);
  }

  async readFile(laneId: string | undefined, path: string): Promise<ReadResult> {
    this.assertOpen();
    return readText(this.runner, laneId === undefined ? this.repoRoot : this.record(laneId).lane.path, path);
  }

  async writeFile(laneId: string | undefined, path: string, text: string, sha: string): Promise<{ sha: string }> {
    this.assertOpen();
    if (laneId === undefined) return writeText(this.runner, this.repoRoot, path, text, sha);
    const record = this.record(laneId);
    this.expectState(record, IDLE_STATES, 'edit');
    const saved = await writeText(this.runner, record.lane.path, path, text, sha);
    record.applied = false; // the lane holds something the base does not
    // the gate judged the lane as it was: a saved edit sends it through the gate again
    if (record.state === 'gate-ok' || record.state === 'gate-failed') this.backToReview(record, { gatedHead: undefined });
    return saved;
  }

  async runGate(laneId: string): Promise<GateResult> {
    this.assertOpen();
    const record = this.record(laneId);
    this.expectState(record, IDLE_STATES, 'run the gate on');
    const gated = await this.gateOnBase(record);
    if ('conflicts' in gated) {
      throw new Error(`the lane conflicts with ${record.lane.base} in ${gated.conflicts.join(', ')}: the gate did not run`);
    }
    return gated.result;
  }

  async merge(laneId: string): Promise<MergeResult> {
    this.assertOpen();
    const record = this.record(laneId);
    if (record.busy) throw new Error(`lane ${laneId} is busy`);
    if (record.state !== 'gate-ok') throw new Error(`lane ${laneId} cannot merge before its gate passes (it is ${record.state})`);
    return this.holding(record, async () => {
      const result = await this.queueMerge(() => this.land(record, 'remove'));
      if (result.merged) await this.cleanUp(record);
      return result;
    });
  }

  async apply(laneId: string): Promise<MergeResult> {
    this.assertOpen();
    const record = this.record(laneId);
    this.expectState(record, IDLE_STATES, 'apply');
    if (record.state !== 'gate-ok') {
      const gated = await this.gateOnBase(record);
      if ('conflicts' in gated) return { merged: false, reason: 'conflict', conflicts: gated.conflicts };
      if (!gated.result.ok) return { merged: false, reason: 'gate-failed' };
    }
    return this.holding(record, () => this.queueMerge(() => this.land(record, 'keep')));
  }

  async reject(laneId: string): Promise<void> {
    this.assertOpen();
    const record = this.record(laneId);
    if (record.busy) throw new Error(`lane ${laneId} is busy`);
    this.expectState(record, REJECTABLE_STATES, 'reject');
    await this.holding(record, async () => {
      try {
        await this.retire(record);
        await this.worktrees.remove(record.id, { deleteBranch: true });
        this.leases.release(record.id);
        Object.assign(record, { state: 'rejected', permissions: [], questions: [] });
        this.emitAll();
      } catch (error) {
        this.update(record, { error: errorMessage(error) });
        throw error;
      }
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.runs.close();
    await Promise.all([...this.records.values()].map((record) => this.retire(record)));
    if (this.ownsRunner) await this.runner.close();
  }

  /**
   * Commits the lane's work, rebases it onto the base and runs the gate on the result: the verdict is about the
   * commit a merge would land. A conflict stops it before the gate runs, with the lane as it was.
   */
  private async gateOnBase(record: LaneRecord): Promise<{ result: GateResult } | { conflicts: string[] }> {
    this.update(record, { state: 'gating', applied: false, gate: undefined, conflicts: undefined, error: undefined });
    try {
      await this.worktrees.commit(record.id, record.subject);
      const conflicts = await rebaseOntoBase(this.runner, record.lane);
      if (conflicts !== undefined) {
        this.update(record, { state: 'review', conflicts });
        return { conflicts };
      }
      const head = (await gitOut(this.runner, record.lane.path, ['rev-parse', 'HEAD'])).trim();
      const result = await runGate(this.runner, record.lane, this.settings.gate);
      this.update(record, { state: result.ok ? 'gate-ok' : 'gate-failed', gate: result, gatedHead: head });
      return { result };
    } catch (error) {
      this.update(record, { state: 'review', error: errorMessage(error) }); // the gate did not run: there is no verdict
      throw error;
    }
  }

  /**
   * Fast-forwards the base to the commit the gate saw. Runs one at a time across lanes, which share the main worktree,
   * and across cockpits, which share the repository.
   * When the base moved or the lane changed since the gate, what would land is not what the gate saw: the lane is
   * rebased and gated again, and tried once more only if that passes.
   */
  private async land(record: LaneRecord, lane: 'keep' | 'remove'): Promise<MergeResult> {
    try {
      for (let attempt = 1; ; attempt++) {
        const checked = record.gatedHead;
        if (checked === undefined) throw new Error(`lane ${record.id} has no gate result to merge`);
        // Other cockpits may be merging in this repository too: the base moves for one at a time.
        const result = await withRepoLock(this.runner, this.repoRoot, () => mergeLane(this.runner, this.repoRoot, record.lane, checked));
        if (result.merged) {
          const done = { conflicts: undefined, error: undefined };
          if (lane === 'keep') Object.assign(record, { ...done, state: 'review', applied: true, gatedHead: undefined });
          else {
            Object.assign(record, { ...done, state: 'merged' });
            this.leases.release(record.id);
          }
          this.emitAll();
          return result;
        }
        if ((result.reason !== 'base-moved' && result.reason !== 'lane-changed') || attempt === LAND_ATTEMPTS) {
          this.backToReview(record, { error: REFUSAL_TEXT[result.reason] });
          return result;
        }
        const gated = await this.gateOnBase(record);
        if ('conflicts' in gated) return { merged: false, reason: 'conflict', conflicts: gated.conflicts };
        if (!gated.result.ok) {
          this.update(record, { error: REFUSAL_TEXT['gate-failed'] });
          return { merged: false, reason: 'gate-failed' };
        }
      }
    } catch (error) {
      this.backToReview(record, { error: errorMessage(error) });
      throw error;
    }
  }

  /** Runs what takes the whole lane: nothing else is done to it meanwhile, and whoever watches is told. */
  private async holding<T>(record: LaneRecord, work: () => Promise<T>): Promise<T> {
    record.busy = true;
    this.emit(record);
    try {
      return await work();
    } finally {
      record.busy = false;
      this.emit(record);
    }
  }

  /** Brings a lane that holds nothing of its own up to the base, so a new message starts from the project as it is now. */
  private async catchUp(record: LaneRecord): Promise<void> {
    const { path, base } = record.lane;
    if ((await gitOut(this.runner, path, ['status', '--porcelain'])).trim() !== '') return;
    const behind = await runGit(this.runner, path, ['merge-base', '--is-ancestor', 'HEAD', base]);
    if (behind.code === 0) await gitOut(this.runner, path, ['merge', '--ff-only', '--quiet', base]);
    else if (behind.code !== 1) throw new Error(`git merge-base failed (exit ${behind.code}): ${behind.stderr.trim()}`);
  }

  /** A merge that did not land: the lane is in review again and its gate verdict no longer stands, so it goes through the gate again. */
  private backToReview(record: LaneRecord, patch: Partial<LaneRecord>): void {
    this.update(record, { ...patch, state: 'review', gate: undefined });
  }

  private specOf(agent: string): AgentSpec {
    const spec = this.settings.agents[agent];
    if (spec === undefined) throw new Error(`unknown agent "${agent}" (configured: ${Object.keys(this.settings.agents).join(', ')})`);
    return spec;
  }

  /** Claims the lane's files, creates its worktree and branch and registers it as `starting`, with no agent yet. */
  private async create(r: { id: string; agent?: string; prompt: string; claims?: string[] }, readOnly: boolean): Promise<LaneRecord> {
    if (r.agent !== undefined) this.specOf(r.agent);
    const existing = this.records.get(r.id);
    if (existing !== undefined && existing.state !== 'rejected' && existing.state !== 'merged') {
      throw new Error(`lane ${r.id} already exists`);
    }
    const claims = r.claims ?? [];
    this.leases.claim(r.id, claims); // all or nothing, and before anything is created

    let lane: Lane;
    try {
      const note = { agent: r.agent, task: (firstLine(r.prompt) ?? '').slice(0, MAX_TASK), claims };
      lane = await this.worktrees.create(r.id, this.settings.base, note);
    } catch (error) {
      this.leases.release(r.id);
      throw error;
    }
    const record = newRecord({ id: r.id, agent: r.agent, prompt: r.prompt, state: 'starting', lane, claims, readOnly });
    this.records.set(r.id, record); // replaces a rejected lane that had this id
    this.emitAll(); // the new lane, and the lanes whose overlaps it changed
    return record;
  }

  /** Starts the lane's agent and runs the prompt. A failure to start shows on the lane, as a failed turn does. */
  private async drive(record: LaneRecord, agent: string, prompt: string): Promise<void> {
    let session: AgentSession | undefined;
    try {
      session = await this.launch(record, this.specOf(agent));
    } catch (error) {
      this.fail(record, errorMessage(error));
      return;
    }
    if (session === undefined) return;
    // the loaded history is in the log already: this lane's task follows it
    if (record.chat !== undefined) record.log = appendEvent(record.log, { type: 'message', kind: 'user', text: prompt });
    await this.runTurn(record, session, prompt);
  }

  /** Starts the lane's agent in its worktree. Throws when it cannot start; gives undefined when the cockpit closed meanwhile. */
  private async launch(record: LaneRecord, spec: AgentSpec): Promise<AgentSession | undefined> {
    // A consultation is read-only whatever the config says: its agent is never given the right to have edits accepted.
    const accepting = this.settings.autoAcceptEdits === true && !record.readOnly ? ({ autoAcceptEdits: true } as const) : {};
    const continuing = record.chat === undefined ? {} : { chat: record.chat };
    const session = await this.startSession({ runner: this.runner, agent: spec, cwd: record.lane.path, variables: this.variables, ...accepting, ...continuing });
    if (this.closed) {
      await session.close(); // closed while the agent was starting
      return undefined;
    }
    record.session = session;
    session.subscribe((event) => this.onEvent(record, event));
    return session;
  }

  /** A lane from an earlier run has no agent: starts the one it was made with. A failure to start leaves the work in review, with the reason. */
  private async resume(record: LaneRecord): Promise<AgentSession | undefined> {
    if (record.agent === undefined) throw new Error(`lane ${record.id} is worked by hand: it has no agent`);
    const spec = this.settings.agents[record.agent];
    if (spec === undefined) {
      throw new Error(`lane ${record.id} was made with agent "${record.agent}", which is not configured (configured: ${Object.keys(this.settings.agents).join(', ')})`);
    }
    this.update(record, { state: 'starting', gate: undefined, conflicts: undefined, error: undefined }); // one prompt at a time
    try {
      return await this.launch(record, spec);
    } catch (error) {
      this.update(record, { state: 'review', error: `the agent did not start: ${errorMessage(error)}` });
      return undefined;
    }
  }

  private async runTurn(record: LaneRecord, session: AgentSession, text: string): Promise<void> {
    this.update(record, { state: 'running', gate: undefined, conflicts: undefined, error: undefined });
    try {
      record.turns.push(await session.prompt(text));
    } catch (error) {
      record.turns.push(undefined); // the agent may have spent before it died, and nobody counted it
      this.fail(record, errorMessage(error));
      return;
    }
    if (TURN_STATES.includes(record.state)) this.update(record, { state: 'review', permissions: [], questions: [] });
  }

  private onEvent(record: LaneRecord, event: AgentEvent): void {
    if (event.type === 'error') {
      this.fail(record, event.message);
      return;
    }
    record.log = appendEvent(record.log, event.type === 'tool' && event.path !== undefined ? { ...event, path: fromLaneRoot(event.path, record.id) } : event);
    if (event.type === 'permission' && record.readOnly) {
      this.sessionOf(record).answerPermission(event.requestId, event.options.find((option) => option.kind === 'reject')?.id ?? 'cancel');
      this.emit(record);
    } else if (event.type === 'permission' && this.bypass && this.allowOnce(record, event)) this.emit(record);
    else if (event.type === 'permission') this.waitFor(record, { permissions: [...record.permissions, event] });
    else if (event.type === 'question') this.waitFor(record, { questions: [...record.questions, event] });
    else this.emit(record);
  }

  /** Answers a request "allow once" for the person and marks it in the log; false when the agent offers no such answer. */
  private allowOnce(record: LaneRecord, request: PermissionEvent): boolean {
    const once = request.options.find((option) => option.kind === 'allow' && option.always !== true);
    if (once === undefined) return false;
    this.sessionOf(record).answerPermission(request.requestId, once.id);
    record.log = record.log.map((entry) => (entry === request ? { ...request, bypassed: true } : entry));
    return true;
  }

  /** What is open for the person changed: the lane waits for the permission first, then for the question, else it runs. */
  private waitFor(record: LaneRecord, open: Partial<Pick<LaneRecord, 'permissions' | 'questions'>>): void {
    const { permissions, questions } = { ...record, ...open };
    const state = permissions.length > 0 ? 'awaiting-permission' : questions.length > 0 ? 'awaiting-answer' : 'running';
    this.update(record, { ...open, state });
  }

  /** The first failure wins; a lane that is over, or whose agent was stopped on purpose, does not fail. */
  private fail(record: LaneRecord, message: string): void {
    if (record.retired || ['failed', 'merged', 'rejected'].includes(record.state)) return;
    this.update(record, { state: 'failed', error: message, permissions: [], questions: [] });
  }

  /** After a merge: the agent stops and the lane's worktree and branch go, since the base has all of it. */
  private async cleanUp(record: LaneRecord): Promise<void> {
    await this.retire(record);
    try {
      await this.worktrees.remove(record.id, { deleteBranch: true });
    } catch (error) {
      this.update(record, { error: `merged, but removing the lane's worktree failed: ${errorMessage(error)}` });
    }
  }

  /** Stops the agent. A refusal to die is reported on the lane, not lost. */
  private async retire(record: LaneRecord): Promise<void> {
    if (record.retired) return;
    record.retired = true;
    try {
      await record.session?.close();
    } catch (error) {
      this.update(record, { error: `the agent did not shut down cleanly: ${errorMessage(error)}` });
    }
  }

  private record(laneId: string): LaneRecord {
    const record = this.records.get(laneId);
    if (record === undefined) throw new Error(`no such lane: ${laneId}`);
    return record;
  }

  private sessionOf(record: LaneRecord): AgentSession {
    if (record.session === undefined) throw new Error(`lane ${record.id} has no agent session`);
    return record.session;
  }

  private expectState(record: LaneRecord, allowed: LaneState[], action: string): void {
    if (record.busy || !allowed.includes(record.state)) {
      throw new Error(`cannot ${action} lane ${record.id} while it is ${record.busy ? 'busy' : record.state}`);
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('the cockpit is closed');
  }

  private update(record: LaneRecord, patch: Partial<LaneRecord>): void {
    Object.assign(record, patch);
    this.emit(record);
  }

  private view(record: LaneRecord): LaneView {
    const spec = record.agent === undefined ? undefined : this.settings.agents[record.agent];
    return {
      id: record.id,
      agent: record.agent,
      prompt: record.prompt,
      state: record.state,
      branch: record.lane.branch,
      claims: [...record.claims],
      overlaps: this.leases.overlaps().filter((overlap) => overlap.a === record.id || overlap.b === record.id),
      pendingPermission: record.permissions[0],
      pendingQuestion: record.questions[0],
      resumed: record.chat === undefined ? undefined : true,
      applied: record.applied ? true : undefined,
      busy: record.busy ? true : undefined,
      readOnly: record.readOnly ? true : undefined,
      log: [...record.log],
      gate: record.gate,
      conflicts: record.conflicts,
      cost: spec === undefined || record.turns.length === 0 ? undefined : laneCost(spec, record.turns),
      error: record.error,
    };
  }

  private emit(record: LaneRecord): void {
    const view = this.view(record);
    for (const listener of [...this.listeners]) {
      try {
        listener(view);
      } catch (error) {
        queueMicrotask(() => {
          throw error; // a broken listener must not corrupt lane state, and must not go unnoticed
        });
      }
    }
  }

  private emitAll(): void {
    for (const record of this.records.values()) this.emit(record);
  }
}

async function assertGitVersion(runner: Runner, cwd: string): Promise<void> {
  const result = await runGit(runner, cwd, ['--version']);
  const found = /git version ((\d+)\.(\d+)\S*)/.exec(result.stdout);
  if (result.code !== 0 || found === null) {
    throw new Error(`cannot tell the git version: ${(result.stdout + result.stderr).trim()}`);
  }
  const [major, minor] = [Number(found[2]), Number(found[3])];
  if (major < MIN_GIT[0] || (major === MIN_GIT[0] && minor < MIN_GIT[1])) {
    const where = runner.kind === 'ssh' ? ' on the server' : '';
    throw new Error(`git ${MIN_GIT.join('.')} or newer is required${where}, found ${found[1]} (merge-tree --write-tree needs it)`);
  }
}

/**
 * Reads `.cockpit.yml` in the workspace and opens a cockpit on it; without one, on the agents `detect` finds. A runner
 * passed in stays the caller's to close.
 */
export async function createCockpit(o: {
  workspace: WorkspaceSpec;
  runner?: Runner;
  startSession?: typeof startAgentSession;
  /** Looks up a key an agent's `envPass` names; this process's environment unless said otherwise. */
  variables?: Variables;
  detect?: Detect;
}): Promise<Cockpit> {
  const runner = o.runner ?? createRunner(o.workspace);
  const repoRoot = o.workspace.path.replace(/\/+$/, '');
  try {
    await assertGitVersion(runner, repoRoot);
    const config = await loadConfig(runner, repoRoot, o.detect);
    const worktrees = createWorktreeManager(runner, repoRoot);
    const cockpit = new LaneController(repoRoot, runner, o.runner === undefined, config, worktrees, o.startSession ?? startAgentSession, o.variables);
    await cockpit.adopt();
    return cockpit;
  } catch (error) {
    if (o.runner === undefined) await runner.close();
    throw error;
  }
}
