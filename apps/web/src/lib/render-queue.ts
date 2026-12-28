/**
 * Runs a few heavy jobs at a time and lets a few more wait. Each PDF starts its own process, so
 * without a limit a burst of downloads could use all the server's memory.
 */
export class QueueFullError extends Error {
  constructor() { super('Too many documents are being prepared. Wait a few seconds and try again.'); }
}

export function createRenderQueue(maxRunning: number, maxWaiting: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async function run<T>(job: () => Promise<T>): Promise<T> {
    if (running >= maxRunning) {
      if (waiting.length >= maxWaiting) throw new QueueFullError();
      await new Promise<void>((resolve) => waiting.push(resolve)); // the finished job hands its place over
    } else {
      running += 1;
    }
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next(); else running -= 1;
    }
  };
}
