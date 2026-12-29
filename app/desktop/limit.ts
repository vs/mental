import { Failure } from "./failure.ts";

/** The length of a limit's steps, and how late the last one asks for another. */
export const STEP_MS = 100;

export interface Limit {
  /** The milliseconds left, which are 0 once the limit is over. */
  left(): number;
  stop(): void;
}

/**
 * Counts down in steps, and each counts as its own length, however late its
 * timer comes. macOS can block the whole process for seconds, and what it waits
 * for has answered meanwhile without being heard. So a last step that comes
 * late is followed by one more, and only one: every limit ends.
 */
export function startLimit(limitMs: number, onOver = () => {}): Limit {
  let left = limitMs;
  let isExtended = false;
  let timer: NodeJS.Timeout;
  const count = () => {
    const step = Math.min(left, STEP_MS);
    const due = performance.now() + step;
    timer = setTimeout(() => {
      left -= step;
      const isLate = performance.now() - due >= STEP_MS;
      if (left === 0 && isLate && !isExtended) {
        isExtended = true;
        left = STEP_MS;
      }
      if (left > 0) count();
      else onOver();
    }, step);
  };
  count();
  return { left: () => left, stop: () => clearTimeout(timer) };
}

/**
 * The system can wait without end for a network volume whose server is gone.
 * The signal tells the work that nobody waits for it any longer.
 */
export async function answerWithin<T>(
  limitMs: number,
  isSlow: (limit: string) => string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const over = Promise.withResolvers<never>();
  const request = new AbortController();
  const limit = startLimit(limitMs, () => {
    const message = isSlow(`${limitMs / 1000} s`);
    over.reject(new Failure({ category: "unavailable", message }));
  });
  try {
    return await Promise.race([work(request.signal), over.promise]);
  } finally {
    limit.stop();
    request.abort();
  }
}

/** Waits for `work`, but throws the signal's reason as soon as it is aborted. */
export async function unlessAborted<T>(
  signal: AbortSignal,
  work: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const aborted = Promise.withResolvers<never>();
  const stop = () => aborted.reject(signal.reason);
  signal.addEventListener("abort", stop);
  try {
    return await Promise.race([work(), aborted.promise]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export const diskIsSlow = (limit: string) =>
  `Reading the disk took longer than ${limit}. A network volume or a disk may not answer: connect it again or eject it, then try again.`;
