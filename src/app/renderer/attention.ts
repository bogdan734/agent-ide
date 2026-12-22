import type { LaneState, LaneView, RunState, RunView } from '../shared/ipc';
import { titleOf } from './title';
import { msg, t } from '../shared/text';

const WORKING: LaneState[] = ['starting', 'running', 'awaiting-permission', 'awaiting-answer'];
const ENDED: Partial<Record<LaneState, string>> = { 'gate-ok': msg('{name} passed the check'), 'gate-failed': msg('{name} failed the check'), failed: msg('{name} failed') };
const RUN_NEWS: Partial<Record<RunState, string>> = {
  'awaiting-plan': msg('{name}: the plan waits for you'),
  'awaiting-budget': msg('{name} waits: the budget is spent'),
  review: msg('{name} is ready to review'),
  failed: msg('{name} failed'),
};

/** What a lane's change means for the person, or nothing. A run speaks for its own lanes, except when one asks. */
export function laneNews(before: LaneView | undefined, after: LaneView, inRun: boolean): string | undefined {
  const name = titleOf(after.prompt, after.id);
  if (after.pendingPermission !== undefined && after.pendingPermission.requestId !== before?.pendingPermission?.requestId) return t('{name} asks for permission', { name });
  if (after.pendingQuestion !== undefined && after.pendingQuestion.requestId !== before?.pendingQuestion?.requestId) return t('{name} has a question', { name });
  if (inRun || after.readOnly === true || before === undefined || before.state === after.state) return undefined;
  if (after.state === 'review') return WORKING.includes(before.state) ? t('{name} is ready to review', { name }) : undefined;
  const ended = ENDED[after.state];
  return ended === undefined ? undefined : t(ended, { name });
}

export function runNews(before: RunView | undefined, after: RunView): string | undefined {
  const news = before?.state === after.state ? undefined : RUN_NEWS[after.state];
  return news === undefined ? undefined : t(news, { name: titleOf(after.prompt, after.id) });
}

/** A system notification while the person is looking elsewhere; a click brings them to what changed. */
export function tell(words: string | undefined, open: () => void): void {
  if (words === undefined || document.hasFocus()) return;
  new Notification('agent-ide', { body: words }).onclick = () => {
    window.focus();
    open();
  };
}
