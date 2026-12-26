import { useCallback, useEffect, useRef, useState } from "react";
import type {
  Host,
  HostError,
  Params,
  Reply,
  RequestName,
  Result,
} from "../host/contract.ts";
import { brokenOff } from "./answers.ts";

/** The workspaces as they are now, whichever window changes them. */
export function useWorkspaces(host: Host) {
  const [listed, setListed] = useState<Result<"workspace.list">>();
  const [unread, setUnread] = useState<HostError>();
  const [refusal, setRefusal] = useState<HostError>();
  const { busy, runUnlessBusy } = useOneAtATime();

  const newest = useRef(0);

  const list = useCallback(async () => {
    const turn = ++newest.current;
    const reply = await host.request("workspace.list", {}).catch(brokenOff);
    if (turn !== newest.current) return;
    if (reply.ok) setListed(reply.value);
    setUnread(reply.ok ? undefined : reply.error);
  }, [host]);

  useEffect(() => {
    list();
    return host.on("workspace.changed", () => list());
  }, [host, list]);

  /** Sends nothing, and returns nothing, while another request is under way. */
  function ask<N extends RequestName>(
    name: N,
    params: Params<N>,
  ): Promise<Reply<Result<N>>> | undefined {
    return runUnlessBusy(async () => {
      const reply = await host.request(name, params).catch(brokenOff);
      setRefusal(reply.ok ? undefined : reply.error);
      const listing = list();
      if (reply.ok) await listing;
      return reply;
    });
  }

  const triesAgain = unread || listed?.problems.some(isUnavailable);
  return {
    listed: listed !== undefined,
    found: listed?.found ?? [],
    open: listed?.open ?? undefined,
    problems: [...(listed?.problems ?? []), refusal, unread].filter(
      (each) => each !== undefined,
    ),
    busy,
    ask,
    list,
    retry: triesAgain ? () => runUnlessBusy(list) : undefined,
  };
}

/** Drops what is asked for while something else still runs. */
function useOneAtATime() {
  const [busy, setBusy] = useState(false);

  async function run<T>(work: () => Promise<T>): Promise<T> {
    setBusy(true);
    const result = await work();
    setBusy(false);
    return result;
  }

  const runUnlessBusy = <T,>(work: () => Promise<T>) =>
    busy ? undefined : run(work);

  return { busy, runUnlessBusy };
}

const isUnavailable = ({ category }: HostError) => category === "unavailable";

export function Problems(props: {
  problems: Pick<HostError, "message">[];
  onRetry: (() => void) | undefined;
}) {
  const messages = new Set(props.problems.map(({ message }) => message));
  return (
    <>
      <div role="alert">
        {[...messages].map((message) => (
          <p key={message} className="problem">
            {message}
          </p>
        ))}
      </div>
      {props.onRetry && (
        <button type="button" onClick={props.onRetry}>
          Try again
        </button>
      )}
    </>
  );
}

export function folderCount(repositories: unknown[]): string {
  return repositories.length === 1
    ? "1 folder"
    : `${repositories.length} folders`;
}
