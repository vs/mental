import { useState } from "react";
import type { HostError, Reply } from "../host/contract.ts";
import { oneAtATime } from "./state/one-at-a-time.ts";

/** The newest answer. After a failure it still holds the value before it. */
export interface Answer<T> {
  value?: T;
  error?: HostError;
}

/** Keeps the newest answer per key; one that changes nothing draws nothing. */
export function useAnswers<T>(same: (one: T, other: T) => boolean) {
  const [answers, setAnswers] = useState<ReadonlyMap<string, Answer<T>>>(
    new Map(),
  );
  const [inTurn] = useState(oneAtATime);
  const [wanted] = useState(() => new Map<string, symbol>());

  function ask(key: string, request: () => Promise<Reply<T>>): void {
    const wish = wanted.get(key) ?? Symbol(key);
    wanted.set(key, wish);
    inTurn(key, async () => {
      const reply = await request().catch(brokenOff);
      if (wanted.get(key) !== wish) return;
      setAnswers((held) => withReply(held, key, reply, same));
    });
  }

  /** Drops the other answers, also those still on their way. */
  function keepOnly(isKept: (key: string) => boolean): void {
    for (const key of wanted.keys()) if (!isKept(key)) wanted.delete(key);
    setAnswers((held) =>
      [...held.keys()].every(isKept)
        ? held
        : new Map([...held].filter(([key]) => isKept(key))),
    );
  }

  return { answers, ask, isAsked: (key: string) => wanted.has(key), keepOnly };
}

export function brokenOff(error: unknown): { ok: false; error: HostError } {
  const message = `The app gave no answer: ${error}. Try again; if it fails again, restart the app.`;
  return { ok: false, error: { category: "internal", message } };
}

function withReply<T>(
  answers: ReadonlyMap<string, Answer<T>>,
  key: string,
  reply: Reply<T>,
  same: (one: T, other: T) => boolean,
): ReadonlyMap<string, Answer<T>> {
  const held = answers.get(key);
  if (!reply.ok) {
    return new Map(answers).set(key, { ...held, error: reply.error });
  }
  if (held?.value && !held.error && same(held.value, reply.value)) {
    return answers;
  }
  return new Map(answers).set(key, { value: reply.value });
}
