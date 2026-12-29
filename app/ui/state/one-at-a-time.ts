type Work = () => Promise<void>;

/**
 * Runs the work of each key one at a time, so an older answer never replaces a
 * newer one. Of the work asked for while some runs, only the newest is done.
 */
export function oneAtATime() {
  const waiting = new Map<string, Work | undefined>();
  return async (key: string, work: Work): Promise<void> => {
    if (waiting.has(key)) {
      waiting.set(key, work);
      return;
    }
    let next: Work | undefined = work;
    while (next) {
      waiting.set(key, undefined);
      await next();
      next = waiting.get(key);
    }
    waiting.delete(key);
  };
}
