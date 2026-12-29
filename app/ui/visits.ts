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
import { joinedHistory, type Restored } from "./state/view-state.ts";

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
  const history = keepSpots(
    historyOf.get(workspace) ?? noHistory,
    here(),
    isAdded,
  );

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
    history,
    /** The newest place that a jump, back, forward or a switch went to. */
    arrived,
    canGoBack: back(history, here()) !== undefined,
    canGoForward: forward(history, here()) !== undefined,
    /** Goes there without a way back from it. */
    turnTo: (spot: Spot) => arrive(history, spot),
    goBack: () => move(back),
    goForward: () => move(forward),
    visit: (spot: Spot) => arrive(visit(history, here(), spot), spot),
    /** For a file that opens by other ways than these, or one that closes. */
    leaveFor: (to: Spot | undefined) =>
      record(to ? visit(history, here(), to) : leave(history, here())),
    /** `before` is what was saved, without what was visited since. */
    restore: (id: string, before: Restored) =>
      setHistoryOf((held) =>
        new Map(held).set(id, joinedHistory(before, held.get(id) ?? noHistory)),
      ),
    dropPlaces(isKept: (place: Place) => boolean): void {
      const now = here();
      const kept = (id: string, each: History) =>
        keepSpots(each, id === workspace ? now : undefined, isKept);
      setHistoryOf(
        (held) => new Map([...held].map(([id, each]) => [id, kept(id, each)])),
      );
    },
  };
}
