/**
 * Bounded concurrency for Teamwork Graph reads. One limiter is shared by every
 * section of a view, so at most `limit` calls are in flight view-wide. A task's
 * own timeout starts only once it holds a slot (queue wait never counts).
 */

/** Calls in flight at once for one view. */
export const TWG_CONCURRENCY = 2;

export type Limiter = <T>(task: () => Promise<T>) => Promise<T>;

export function createLimiter(limit: number = TWG_CONCURRENCY): Limiter {
  const max = Math.max(1, Math.floor(limit));
  let active = 0;
  const waiting: Array<() => void> = [];
  // A released slot passes straight to the next waiter (FIFO), or frees up.
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else active -= 1;
  };
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    else active += 1;
    try {
      return await task();
    } finally {
      release();
    }
  };
}

/**
 * Runs `fn` over `items` with bounded concurrency; results keep the input order
 * regardless of completion order. `limit` may be a number or a shared limiter.
 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number | Limiter,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const run = typeof limit === 'function' ? limit : createLimiter(limit);
  return Promise.all(items.map((item, index) => run(() => fn(item, index))));
}
