import { useRef, useState } from "react";
import type { HostError, Reply } from "../host/contract.ts";
import { brokenOff } from "./answers.ts";

export interface Refusal {
  error: HostError;
  /** How many times in a row it was refused. */
  times: number;
  again: () => void;
}

type Request = () => Promise<Reply<void>>;

/**
 * Makes requests about several things, and holds by their keys why the newest
 * one about each was refused, if it was.
 */
export function useRefusals() {
  const [refusals, setRefusals] = useState<ReadonlyMap<string, Refusal>>(
    new Map(),
  );
  const newest = useRef(new Map<string, Promise<Reply<void>>>());

  async function ask(about: string, request: Request): Promise<void> {
    const asked = request();
    newest.current.set(about, asked);
    const reply = await asked.catch(brokenOff);
    if (newest.current.get(about) !== asked) return;
    const again = () => ask(about, request);
    setRefusals((held) => {
      const others = [...held].filter(([key]) => key !== about);
      if (reply.ok) return new Map(others);
      const times = (held.get(about)?.times ?? 0) + 1;
      const refusal = { error: reply.error, times, again };
      return new Map([...others, [about, refusal]]);
    });
  }

  const drop = (about: string) =>
    setRefusals((held) => new Map([...held].filter(([key]) => key !== about)));
  return { refusals, ask, drop };
}

/** The same for requests that are all about one thing. */
export function useRefusal() {
  const { refusals, ask } = useRefusals();
  return {
    refusal: refusals.get(""),
    ask: (request: Request) => ask("", request),
  };
}
