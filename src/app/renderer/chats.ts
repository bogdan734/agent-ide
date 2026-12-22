import type { LaneView, RunStep, RunView } from '../shared/ipc';
import { titleOf } from './title';
import { msg, t } from '../shared/text';

/** What a chat that a quick run answers shows beside its lane: the message as sent, who took over, and what stopped it. */
export type Chat = { asked: string; from?: string; error?: string };

/** A lane that works under a chat: an attempt that gave way, or a helper of a run. */
export type SubChat = { lane: LaneView; label: string };

// the queue names a later attempt of the same task after the first, with a letter: q1-1, then q1-1b
const LATER = /^(q\d+-\d+)([b-z])$/;
const PART: Record<RunStep['kind'], string> = { plan: msg('Plan'), write: msg('Work'), gate: msg('Work'), critic: msg('Review') };

/** What a writer lane of a run works on: the plan's task of the number in its name (r1-2 and r1-2b do the second). */
export const writerTitle = (run: RunView, lane: LaneView): string => run.plan?.[Number(/-(\d+)[b-z]?$/.exec(lane.id)?.[1]) - 1]?.title ?? titleOf(lane.prompt, lane.id);

/** Of each task of a run, the lane now on it: where a message to the run can go. */
export function runWriters(run: RunView, lanes: LaneView[]): LaneView[] {
  const latest = new Map<string, string>();
  for (const step of run.steps) if (step.kind === 'write') latest.set(step.lane.replace(/[b-z]$/, ''), step.lane);
  const now = new Set(latest.values());
  return lanes.filter((lane) => now.has(lane.id) && lane.state !== 'rejected');
}

/**
 * Each piece of work is one chat, and the lanes that worked for it are its sub-chats. A quick run is a message answered
 * by whoever writes for it now: `answering` gives that lane for each of its lanes, `runs` gives it for the run, which is
 * then not listed beside it, and `chats` is keyed by it. Other runs are listed themselves. A run that waits for a budget
 * is one of those: only its own page has the field to give it. `subs` is keyed by the chat's lane or run, and `hidden`
 * names the lanes that are listed only under one.
 */
export function groupChats(runs: RunView[], lanes: LaneView[]) {
  const byId = new Map(lanes.map((lane) => [lane.id, lane]));
  const answering = new Map<string, string>();
  const quickRuns = new Map<string, string>();
  const chats = new Map<string, Chat>();
  const subs = new Map<string, SubChat[]>();
  const hidden = new Set<string>();
  const under = (chat: string, id: string, part: string) => {
    const lane = byId.get(id);
    if (lane === undefined || hidden.has(id)) return;
    hidden.add(id);
    subs.set(chat, [...(subs.get(chat) ?? []), { lane, label: `${part} · ${lane.agent ?? t('by hand')}` }]);
  };

  // after a restart the runs are forgotten, and the lanes' names still say which attempt came last
  for (const lane of lanes.toSorted((a, b) => a.id.localeCompare(b.id))) {
    const [, first, letter] = LATER.exec(lane.id) ?? [];
    if (first === undefined || letter === undefined) continue;
    for (const earlier of [first, ...'bcdefghijklmnopqrstuvwxyz'.slice(0, letter.charCodeAt(0) - 98).split('').map((mark) => first + mark)]) answering.set(earlier, lane.id);
  }
  for (const run of runs) {
    if (run.preset !== 'quick' || run.state === 'awaiting-budget') {
      for (const step of run.steps) {
        const lane = byId.get(step.lane);
        if (lane !== undefined) under(run.id, step.lane, step.kind === 'write' ? writerTitle(run, lane) : t(PART[step.kind]));
      }
      continue;
    }
    const writes = run.steps.filter((step) => step.kind === 'write');
    const last = writes.at(-1);
    if (last === undefined || !byId.has(last.lane)) continue;
    const before = writes.findLast((step) => step.lane !== last.lane);
    quickRuns.set(run.id, last.lane);
    for (const step of writes) answering.set(step.lane, last.lane);
    chats.set(last.lane, { asked: run.prompt, ...(before?.agent === undefined ? {} : { from: before.agent }), ...(run.error === undefined ? {} : { error: run.error }) });
  }
  for (const [id, chat] of answering) if (id !== chat) under(chat, id, t('Earlier attempt'));
  return { answering, runs: quickRuns, chats, subs, hidden };
}
