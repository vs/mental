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
  update,
  visit,
} from "./state/history.ts";

/** Where jumps went in each workspace, and the ways back and forward. */
export function useVisits(shown: {
  workspace: string;
  isLinked: (place: Place) => boolean;
  /** Where the user is; nowhere while no tab is open. */
  here: () => Spot | undefined;
  open: (spot: Spot) => void;
}) {
  const { workspace, isLinked, here, open } = shown;
  const [historyOf, setHistoryOf] = useState<ReadonlyMap<string, History>>(
    new Map(),
  );
  const [arrived, setArrived] = useState<Spot>();
  const history = keepSpots(historyOf.get(workspace) ?? noHistory, isLinked);
  const left = leave(history, here());

  function arrive(next: History, spot: Spot): void {
    setHistoryOf(new Map(historyOf).set(workspace, next));
    setArrived(spot);
    open(spot);
  }

  function move(step: typeof back): void {
    const next = step(leave(history, here()));
    arrive(next, { ...(next.spots[next.at] as Spot) });
  }

  return {
    /** The newest place that a jump, back or forward went to. */
    arrived,
    canGoBack: left.at > 0,
    canGoForward: left.at < left.spots.length - 1,
    goBack: () => move(back),
    goForward: () => move(forward),
    visit: (spot: Spot) => arrive(visit(history, here(), spot), spot),
    /** For a file that is left by other ways than these. */
    leaveFile(): void {
      setHistoryOf(new Map(historyOf).set(workspace, update(history, here())));
    },
    dropPlaces(isKept: (place: Place) => boolean): void {
      setHistoryOf(
        (held) =>
          new Map([...held].map(([id, each]) => [id, keepSpots(each, isKept)])),
      );
    },
  };
}
