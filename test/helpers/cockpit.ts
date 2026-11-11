import type { Cockpit, LaneState, LaneView } from '../../src/core/cockpit';

/** Resolves with the lane's view once it is in `state`; rejects after `timeoutMs` saying where it was. */
export function waitForLaneState(cockpit: Cockpit, id: string, state: LaneState, timeoutMs = 10_000): Promise<LaneView> {
  return new Promise((resolve, reject) => {
    const find = () => cockpit.lanes().find((lane) => lane.id === id);
    const check = (): void => {
      const view = find();
      if (view?.state !== state) return;
      off();
      clearTimeout(timer);
      resolve(view);
    };
    const off = cockpit.onChange((changed) => changed.id === id && check());
    const timer = setTimeout(() => {
      off();
      reject(new Error(`lane ${id} did not reach ${state}; it is ${find()?.state}`));
    }, timeoutMs);
    check();
  });
}
