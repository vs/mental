import type { EventName, Payload, Usage } from "../../host/contract.ts";

type Finished = Payload<"usages.finished">;

/** A usage in one line, with its name in brackets. */
export function shortly(
  { place, line, name, matchedByName }: Usage,
  nameOf: (repository: string) => string,
): string {
  const { from, to } = name;
  const marked = `${line.slice(0, from)}[${line.slice(from, to)}]${line.slice(to)}`;
  const how = matchedByName ? " (matched by name)" : "";
  return `${nameOf(place.repository)} ${place.path}:${place.line}:${place.column} ${marked}${how}`;
}

/** Keeps what the desktop part tells of its searches, for a test to wait for. */
export function heardUsages() {
  const found: Payload<"usages.found">[] = [];
  const finished: Finished[] = [];
  const waiting = new Set<() => void>();

  function hear(event: EventName, payload: unknown): void {
    if (event === "usages.found") found.push(payload as (typeof found)[number]);
    if (event === "usages.finished") finished.push(payload as Finished);
    for (const look of [...waiting]) look();
  }

  function until(isSo: () => boolean): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const look = () => {
      if (!isSo()) return;
      waiting.delete(look);
      resolve();
    };
    waiting.add(look);
    look();
    return promise;
  }

  const usagesOf = (search: string): Usage[] =>
    found
      .filter((each) => each.search === search)
      .flatMap((each) => each.usages);
  const finishedOf = (search: string) =>
    finished.filter((each) => each.search === search);
  return {
    hear,
    until,
    found,
    finished,
    usagesOf,
    finishedOf,
    /** Settles once this many repositories have finished. */
    ended: (search: string, repositories: number) =>
      until(() => finishedOf(search).length >= repositories),
  };
}
