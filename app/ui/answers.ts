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

  function ask(key: string, request: () => Promise<Reply<T>>): void {
    inTurn(key, async () => {
      const reply = await request();
      setAnswers((held) => withReply(held, key, reply, same));
    });
  }

  function keepOnly(keys: ReadonlySet<string>): void {
    setAnswers((held) =>
      [...held.keys()].every((key) => keys.has(key))
        ? held
        : new Map([...held].filter(([key]) => keys.has(key))),
    );
  }

  return { answers, ask, keepOnly };
}

function withReply<T>(
  answers: ReadonlyMap<string, Answer<T>>,
  key: string,
  reply: Reply<T>,
  same: (one: T, other: T) => boolean,
): ReadonlyMap<string, Answer<T>> {
  const held = answers.get(key);
  if (!reply.ok) {
    if (held?.error?.message === reply.error.message) return answers;
    return new Map(answers).set(key, { ...held, error: reply.error });
  }
  if (held?.value && !held.error && same(held.value, reply.value)) {
    return answers;
  }
  return new Map(answers).set(key, { value: reply.value });
}
