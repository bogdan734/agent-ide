/** Returns a function that runs async tasks one at a time, in call order. A failed task rejects its own caller only. */
export function serial(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (task) => {
    const result = tail.then(task);
    tail = result.catch(() => undefined); // the caller gets the failure through `result`; the chain must go on
    return result;
  };
}
