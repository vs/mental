import type { Language } from "../../host/contract.ts";
import { Failure } from "../failure.ts";
import { answerWithin, diskIsSlow } from "../limit.ts";
import { Gone } from "../servers/failures.ts";
import type { Conversation } from "../servers/server.ts";
import { DISK_MS, type Navigation } from "./asked.ts";

/** rust-analyzer can take 1.8 GB for one repository, ty a tenth of it. */
export const AT_ONCE: Record<Language, number> = { python: 4, rust: 2 };

/** The one search of its kind that goes on: the next one ends it. */
export class NewestSearch {
  #current: { id: string; over: AbortController } | undefined;

  begin(id: string): AbortSignal {
    this.end();
    const over = new AbortController();
    this.#current = { id, over };
    return over.signal;
  }

  cancel(id: string): void {
    if (this.#current?.id === id) this.end();
  }

  /** Gives the search it ended, if one went on. */
  end(): string | undefined {
    const ended = this.#current;
    this.#current = undefined;
    ended?.over.abort(stopped());
    return ended?.id;
  }
}

/** What a search that was ended says of what it hadn't finished. */
export const stopped = () =>
  new Failure({
    category: "unavailable",
    message:
      "The search was stopped before this repository was finished: the workspace changed. Search again.",
  });

/** Does the work for each of them, so many at the same time. */
export async function workThrough<T>(
  all: T[],
  atOnce: number,
  signal: AbortSignal,
  work: (each: T) => Promise<void>,
): Promise<void> {
  const waiting = all.values();
  const go = async () => {
    for (const each of waiting) {
      if (signal.aborted) return;
      await work(each);
    }
  };
  await Promise.all(Array.from({ length: atOnce }, go));
}

/** What one search asks of one server. */
export interface Asking {
  server: Conversation;
  limitMs: number;
  /** Aborted once the search is over, or this server's time. */
  signal: AbortSignal;
}

/**
 * Talks with the server of a linked repository, which has `limitMs` once it is
 * ready. The server is told to stop once the time is over or the signal aborts.
 */
export async function askIn<T>(
  {
    store,
    servers,
    diskMs = DISK_MS,
    signal: searching,
  }: Navigation & { signal: AbortSignal },
  { repository: id, language }: { repository: string; language: Language },
  { limitMs, isSlow }: { limitMs: number; isSlow: (limit: string) => string },
  talk: (asking: Asking) => Promise<T>,
): Promise<T> {
  const late = new AbortController();
  const signal = AbortSignal.any([searching, late.signal]);
  const { answer } = await answerWithin(diskMs, diskIsSlow, () =>
    store.withRepository(id, (repository) => ({
      answer: servers.converse(
        repository,
        language,
        (server) =>
          answerWithin(limitMs, isSlow, () =>
            talk({ server, limitMs, signal }),
          ).catch((error: unknown) => {
            if (!(error instanceof Gone)) late.abort(error);
            throw error;
          }),
        signal,
      ),
    })),
  );
  return answer;
}

/** Why a search failed. An error of the app's own is told of too. */
export function whyNot(error: unknown): Pick<Failure, "message" | "command"> {
  const { message, command } = error instanceof Failure ? error : broken(error);
  return { message, command };
}

/** Without it, the page would wait for the repository without end. */
const broken = (error: unknown) =>
  new Failure({
    category: "internal",
    message: `The search failed: ${error}\nTry again; if it fails again, restart the app.`,
  });
