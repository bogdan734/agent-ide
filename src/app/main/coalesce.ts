/**
 * Passes on values per key, at most one per `intervalMs`: the first value of a quiet key goes out at once, later ones
 * wait and only the newest of them is sent when the interval ends. For values that each replace the one before, such
 * as a lane's snapshot, so what a dropped value held is in the next one.
 */
export function latestPerKey<T extends object>(
  intervalMs: number,
  deliver: (key: string, value: T) => void,
): { push(key: string, value: T): void; stop(): void } {
  const timers = new Map<string, ReturnType<typeof setTimeout>>(); // a key has one while it is inside an interval
  const waiting = new Map<string, T>();

  const send = (key: string, value: T): void => {
    deliver(key, value);
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        const next = waiting.get(key);
        waiting.delete(key);
        if (next !== undefined) send(key, next);
      }, intervalMs),
    );
  };

  return {
    push(key, value) {
      if (timers.has(key)) waiting.set(key, value);
      else send(key, value);
    },
    /** Drops what is waiting: nothing is sent after this. */
    stop() {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      waiting.clear();
    },
  };
}
