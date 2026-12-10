export const inputCommandGuardMs = 2_000;

type Scheduler = {
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
  setTimeout: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
};

/**
 * Serializes provider input per session so a slow command is never overtaken by a later one.
 * A command that does not settle within the guard resolves with its fallback result and the
 * queue continues; the hung work is not awaited further.
 */
export function createSessionInputQueue(scheduler: Scheduler = globalThis) {
  const tails = new Map<string, Promise<unknown>>();

  function enqueue<T>(
    sessionId: string,
    task: () => Promise<T>,
    onTimeout: () => T,
    guardMs = inputCommandGuardMs,
  ): Promise<T> {
    const previous = tails.get(sessionId) ?? Promise.resolve();
    const run = previous.then(() => guarded(task, onTimeout, guardMs));
    const tail = run.catch(() => undefined);
    tails.set(sessionId, tail);
    void tail.then(() => {
      if (tails.get(sessionId) === tail) tails.delete(sessionId);
    });
    return run;
  }

  function guarded<T>(task: () => Promise<T>, onTimeout: () => T, guardMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = scheduler.setTimeout(() => resolve(onTimeout()), guardMs);
      let work: Promise<T>;
      try {
        work = task();
      } catch (error) {
        scheduler.clearTimeout(timer);
        reject(error);
        return;
      }
      work.then(
        (value) => { scheduler.clearTimeout(timer); resolve(value); },
        (error: unknown) => { scheduler.clearTimeout(timer); reject(error); },
      );
    });
  }

  return {
    enqueue,
    pending: (sessionId: string) => tails.has(sessionId),
  };
}
