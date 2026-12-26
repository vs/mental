import { useRef, useState } from "react";
import type { HostError, Reply } from "../host/contract.ts";
import { brokenOff } from "./answers.ts";

export interface Refusal {
  error: HostError;
  again: () => void;
}

/** Makes requests, and holds why the newest one was refused, if it was. */
export function useRefusal() {
  const [refusal, setRefusal] = useState<Refusal>();
  const newest = useRef<Promise<Reply<void>>>(undefined);

  async function ask(request: () => Promise<Reply<void>>): Promise<void> {
    const asked = request();
    newest.current = asked;
    const reply = await asked.catch(brokenOff);
    if (newest.current !== asked) return;
    const again = () => ask(request);
    setRefusal(reply.ok ? undefined : { error: reply.error, again });
  }

  return { refusal, ask };
}
