import type { Cockpit, LaneState, LaneView } from './cockpit';
import type { MergeResult } from './merge';
import { assignRoles } from './roles';
import { ACTIVE_RUN_STATES, gateText } from './run';

/** A message the person sent that has not started: for a chat (`lane`), or a task of its own. `error` says why it could not start. */
export type QueuedMessage = { id: string; text: string; lane?: string; error?: string };

/**
 * What the person typed, in the order they typed it, started as soon as it can be. A message for a chat waits for that
 * chat to be free. A message with no chat is a task of its own: a quick run, as many at once as the queue allows. With
 * auto-apply, a finished chat's work is landed on the base and the chat goes on.
 */
export interface MessageQueue {
  add(text: string, lane?: string): void;
  /** Takes out a message that has not started; one that has is not touched. */
  remove(id: string): void;
  /** Tries again the messages that could not start: what stopped them, such as a sign-in, may be done now. */
  retry(): void;
  waiting(): QueuedMessage[];
  onChange(cb: (waiting: QueuedMessage[]) => void): () => void;
  close(): void;
}

const IDLE: LaneState[] = ['review', 'gate-ok', 'gate-failed'];
// a lane in one of these takes no message now or later: it is sent anyway, and the refusal says why
const ENDED: LaneState[] = ['failed', 'merged', 'rejected'];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class Queue implements MessageQueue {
  private messages: QueuedMessage[] = [];
  private readonly listeners = new Set<(waiting: QueuedMessage[]) => void>();
  /** The runs of this queue's tasks that are not done, their landing included. */
  private readonly tasks = new Set<string>();
  /** The chats a message of this queue is being worked in. */
  private readonly chats = new Set<string>();
  private readonly stop: (() => void)[];
  private count = 0;
  private scheduled = false;
  private closed = false;

  constructor(
    private readonly cockpit: Cockpit,
    private readonly options: { parallel: number; autoApply(): boolean },
  ) {
    this.stop = [cockpit.onChange(() => this.schedule()), cockpit.runs.onChange(() => this.schedule())];
  }

  add(text: string, lane?: string): void {
    const message = text.trim();
    if (message === '') throw new Error('an empty message has nothing to do');
    this.messages.push({ id: `m${++this.count}`, text: message, ...(lane === undefined ? {} : { lane }) });
    this.changed();
    this.pump();
  }

  remove(id: string): void {
    this.messages = this.messages.filter((message) => message.id !== id);
    this.changed();
  }

  retry(): void {
    this.messages = this.messages.map(({ error: _, ...message }) => message);
    this.changed();
    this.pump();
  }

  waiting(): QueuedMessage[] {
    return this.messages.map((message) => ({ ...message }));
  }

  onChange(cb: (waiting: QueuedMessage[]) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  close(): void {
    this.closed = true;
    this.stop.forEach((off) => off());
    this.listeners.clear();
  }

  /** Starts, in the order they were sent, every message that can start now. */
  private pump(): void {
    if (this.closed) return;
    for (const message of this.messages.filter((waiting) => waiting.error === undefined)) {
      if (message.lane === undefined) {
        if (this.tasks.size < this.options.parallel) this.startTask(message);
      } else if (this.canTake(message.lane)) this.sendToChat(message, message.lane);
    }
  }

  // after the cockpit is done with what it is telling: a call from inside its emit would see it half changed
  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.pump();
    });
  }

  private canTake(laneId: string): boolean {
    if (this.chats.has(laneId)) return false;
    const view = this.lane(laneId);
    if (view === undefined || ENDED.includes(view.state)) return true;
    if (!IDLE.includes(view.state) || view.busy === true) return false;
    // a run works its lanes by itself, and a task of this queue is not done before its work is landed
    return !this.cockpit.runs.runs().some((run) => (ACTIVE_RUN_STATES.includes(run.state) || this.tasks.has(run.id)) && run.steps.some((step) => step.lane === laneId));
  }

  private startTask(message: QueuedMessage): void {
    const id = this.nextRunId();
    this.tasks.add(id);
    this.start(
      message,
      async () => {
        const roles = assignRoles(this.cockpit.agents(), { preset: 'quick', prompt: message.text });
        await this.cockpit.runs.start({ id, prompt: message.text, preset: 'quick', roles });
        const run = this.cockpit.runs.runs().find((found) => found.id === id);
        const lane = run?.state === 'review' ? run.steps.findLast((step) => step.kind === 'write')?.lane : undefined;
        if (lane !== undefined && this.options.autoApply()) await this.land(lane);
      },
      () => this.tasks.delete(id),
    );
  }

  private sendToChat(message: QueuedMessage, lane: string): void {
    this.chats.add(lane);
    this.start(
      message,
      async () => {
        await this.cockpit.prompt(lane, message.text);
        if (this.options.autoApply()) await this.landOrFix(lane);
      },
      () => this.chats.delete(lane),
    );
  }

  /** Takes the message off the queue and does its work; a failure puts it back, with the reason. */
  private start(message: QueuedMessage, work: () => Promise<void>, done: () => void): void {
    this.messages = this.messages.filter((waiting) => waiting !== message);
    this.changed();
    work()
      .catch((error: unknown) => {
        this.messages.push({ ...message, error: errorMessage(error) });
      })
      .finally(() => {
        done();
        this.changed();
        this.schedule();
      });
  }

  /** Lands what a chat changed; nothing when it changed nothing. */
  private async land(laneId: string): Promise<MergeResult | undefined> {
    if (this.lane(laneId)?.state === 'failed') return undefined;
    if ((await this.cockpit.review(laneId)).length === 0) return undefined;
    return this.cockpit.apply(laneId);
  }

  /** A follow-up has no run to retry it, so a red gate gets it one more turn here. */
  private async landOrFix(laneId: string): Promise<void> {
    const result = await this.land(laneId);
    const gate = this.lane(laneId)?.gate;
    if (result === undefined || result.merged || result.reason !== 'gate-failed' || gate === undefined) return;
    await this.cockpit.prompt(laneId, `The gate failed.\n${gateText(gate)}\nFix the work so that the gate passes.`);
    await this.land(laneId);
  }

  /** The next q-number that no run and no lane has had, in this run of the app or an earlier one. */
  private nextRunId(): string {
    const taken = new Set([...this.tasks, ...this.cockpit.runs.runs().map((run) => run.id), ...this.cockpit.lanes().map((lane) => lane.id.split('-')[0] as string)]);
    let n = 1;
    while (taken.has(`q${n}`)) n++;
    return `q${n}`;
  }

  private lane(laneId: string): LaneView | undefined {
    return this.cockpit.lanes().find((lane) => lane.id === laneId);
  }

  private changed(): void {
    const waiting = this.waiting();
    for (const listener of [...this.listeners]) listener(waiting);
  }
}

export function createQueue(cockpit: Cockpit, options: { parallel: number; autoApply(): boolean }): MessageQueue {
  return new Queue(cockpit, options);
}
