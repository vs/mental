import type { EventName, Payload, Usage } from "../../host/contract.ts";
import { untilSo } from "./heard-events.ts";

type Finished = Payload<"usages.finished">;

/** A usage in one line, with its name in brackets. */
export function shortly(
  { place, line, name, match }: Usage,
  nameOf: (repository: string) => string,
): string {
  const { from, to } = name;
  const marked = `${line.slice(0, from)}[${line.slice(from, to)}]${line.slice(to)}`;
  const how = {
    exact: "",
    copy: " (through an installed copy)",
    name: " (matched by name)",
  }[match];
  return `${nameOf(place.repository)} ${place.path}:${place.line}:${place.column} ${marked}${how}`;
}

/** Keeps what the desktop part tells of its searches, for a test to wait for. */
export function heardUsages() {
  const found: Payload<"usages.found">[] = [];
  const finished: Finished[] = [];
  const { look, until } = untilSo();

  function hear(event: EventName, payload: unknown): void {
    if (event === "usages.found") found.push(payload as (typeof found)[number]);
    if (event === "usages.finished") finished.push(payload as Finished);
    look();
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
