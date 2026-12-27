import { useState } from "react";
import type { Place } from "../host/contract.ts";
import {
  back,
  forward,
  type History,
  keepSpots,
  leave,
  noHistory,
  type Spot,
  visit,
} from "./state/history.ts";

/** Where the user was in each workspace, and the ways back and forward. */
export function useVisits(shown: {
  workspace: string;
  isAdded: (place: Place) => boolean;
  /** Where the user is; nowhere while no tab is open. */
  here: () => Spot | undefined;
  open: (spot: Spot) => void;
}) {
  const { workspace, isAdded, here, open } = shown;
  const [historyOf, setHistoryOf] = useState<ReadonlyMap<string, History>>(
    new Map(),
  );
  const [arrived, setArrived] = useState<Spot>();
  const history = keepSpots(historyOf.get(workspace) ?? noHistory, isAdded);

  function record(next: History): void {
    setHistoryOf(new Map(historyOf).set(workspace, next));
  }

  function arrive(next: History, spot: Spot): void {
    record(next);
    setArrived(spot);
    open(spot);
  }

  /** Only for a way that can be gone. */
  function move(step: typeof back): void {
    const next = step(history, here()) as History;
    arrive(next, { ...(next.spots[next.at] as Spot) });
  }

  return {
    /** The newest place that a jump, back or forward went to. */
    arrived,
    canGoBack: back(history, here()) !== undefined,
    canGoForward: forward(history, here()) !== undefined,
    goBack: () => move(back),
    goForward: () => move(forward),
    visit: (spot: Spot) => arrive(visit(history, here(), spot), spot),
    /** For a file that opens by other ways than these. */
    comeTo: (spot: Spot) => record(visit(history, here(), spot)),
    /** For a file that is left with nowhere to go. */
    leaveFile: () => record(leave(history, here())),
    dropPlaces(isKept: (place: Place) => boolean): void {
      setHistoryOf(
        (held) =>
          new Map([...held].map(([id, each]) => [id, keepSpots(each, isKept)])),
      );
    },
  };
}
