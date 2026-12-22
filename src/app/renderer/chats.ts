import type { LaneView, RunView } from '../shared/ipc';

/** What a chat that a quick run answers shows beside its lane: the message as sent, who took over, and what stopped it. */
export type Chat = { asked: string; from?: string; error?: string };

// the queue names a later attempt of the same task after the first, with a letter: q1-1, then q1-1b
const LATER = /^(q\d+-\d+)([b-z])$/;

/**
 * Each piece of work is one chat. A quick run is a message answered by whoever writes for it now: `writers` gives, for
 * each lane of such work, the lane that answers; `runs` gives it for the run, which is then not listed beside it; `chats`
 * is keyed by the answering lane. Other runs are listed themselves, and `inRuns` names the lanes they keep to
 * themselves. A run that waits for a budget is one of those: only its own page has the field to give it.
 */
export function quickChats(runs: RunView[], lanes: LaneView[]): { writers: Map<string, string>; runs: Map<string, string>; chats: Map<string, Chat>; inRuns: Set<string> } {
  const found = { writers: new Map<string, string>(), runs: new Map<string, string>(), chats: new Map<string, Chat>(), inRuns: new Set<string>() };
  // after a restart the runs are forgotten, and the lanes' names still say which attempt came last
  for (const lane of lanes.toSorted((a, b) => a.id.localeCompare(b.id))) {
    const [, first, letter] = LATER.exec(lane.id) ?? [];
    if (first === undefined || letter === undefined) continue;
    for (const earlier of [first, ...'bcdefghijklmnopqrstuvwxyz'.slice(0, letter.charCodeAt(0) - 98).split('').map((mark) => first + mark)]) found.writers.set(earlier, lane.id);
  }
  for (const run of runs) {
    if (run.preset !== 'quick' || run.state === 'awaiting-budget') {
      for (const step of run.steps) found.inRuns.add(step.lane);
      continue;
    }
    const writes = run.steps.filter((step) => step.kind === 'write');
    const last = writes.at(-1);
    if (last === undefined || !lanes.some((lane) => lane.id === last.lane)) continue;
    const before = writes.findLast((step) => step.lane !== last.lane);
    found.runs.set(run.id, last.lane);
    for (const step of writes) found.writers.set(step.lane, last.lane);
    found.chats.set(last.lane, { asked: run.prompt, ...(before?.agent === undefined ? {} : { from: before.agent }), ...(run.error === undefined ? {} : { error: run.error }) });
  }
  return found;
}
