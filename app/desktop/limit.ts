import { Failure } from "./failure.ts";

/**
 * The system can wait without end for a network volume whose server is gone.
 * The signal tells the work that nobody waits for it any longer.
 */
export async function answerWithin<T>(
  limitMs: number,
  isSlow: (limit: string) => string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const limit = Promise.withResolvers<never>();
  const request = new AbortController();
  const timer = setTimeout(() => {
    const message = isSlow(`${limitMs / 1000} s`);
    limit.reject(new Failure({ category: "unavailable", message }));
  }, limitMs);
  try {
    return await Promise.race([work(request.signal), limit.promise]);
  } finally {
    clearTimeout(timer);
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
