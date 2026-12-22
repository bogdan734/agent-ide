import type { LaneState, RunState } from '../shared/ipc';
import { msg, t } from '../shared/text';

const WORDS: Record<LaneState | RunState, string> = {
  starting: msg('starting'),
  running: msg('running'),
  'awaiting-permission': msg('awaiting-permission'),
  'awaiting-answer': msg('awaiting-answer'),
  review: msg('review'),
  gating: msg('gating'),
  'gate-ok': msg('gate-ok'),
  'gate-failed': msg('gate-failed'),
  merged: msg('merged'),
  rejected: msg('rejected'),
  failed: msg('failed'),
  planning: msg('planning'),
  'awaiting-plan': msg('awaiting-plan'),
  'awaiting-budget': msg('awaiting-budget'),
  writing: msg('writing'),
  reviewing: msg('reviewing'),
  aborted: msg('aborted'),
};

export function StateBadge({ state }: { state: LaneState | RunState }) {
  return (
    <span className="badge" data-state={state}>
      {t(WORDS[state])}
    </span>
  );
}
