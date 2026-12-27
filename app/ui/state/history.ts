import type { Place } from "../../host/contract.ts";

/** A place, and how the view shows it. */
export interface Spot {
  place: Place;
  /** Without it, the view puts the place's line in its middle. */
  scrollTop?: number | undefined;
  /**
   * The text the place was left in. Without it, as for a file whose text is too
   * large to keep with each place, the place is in the text that the file has.
   */
  text?: string | undefined;
  /** For a place found through an installed copy, the declaration there. */
  installedCopy?: Place | null | undefined;
}

/** The places that jumps left and went to, and which one the user is at. */
export interface History {
  spots: Spot[];
  /** 0 while there are none. */
  at: number;
}

export const noHistory: History = { spots: [], at: 0 };

const LONGEST = 200;

/** Records a jump from one place to another, and forgets what was forward. */
export function visit(
  history: History,
  from: Spot | undefined,
  to: Spot,
): History {
  if (from && isSamePlace(from.place, to.place)) return history;
  const { spots, at } = leave(history, from);
  const reached = [...spots.slice(0, at + 1), to];
  return latest(reached, reached.length - 1);
}

/**
 * Keeps where the user is now, before back or forward leaves it. A file that no
 * jump led to goes between the places around it.
 */
export function leave(history: History, now: Spot | undefined): History {
  if (!now) return history;
  const { spots, at } = history;
  const current = spots[at];
  if (!current) return { spots: [now], at: 0 };
  if (isSameFile(current.place, now.place)) return update(history, now);
  return latest(spots.toSpliced(at + 1, 0, now), at + 1);
}

/** Keeps where the user is now, if it is the file of the current place. */
export function update(history: History, now: Spot | undefined): History {
  const { spots, at } = history;
  const current = spots[at];
  const isCurrent = current && now && isSameFile(current.place, now.place);
  return isCurrent ? { spots: spots.with(at, now), at } : history;
}

export function back({ spots, at }: History): History {
  return { spots, at: Math.max(at - 1, 0) };
}

export function forward({ spots, at }: History): History {
  return { spots, at: Math.min(at + 1, Math.max(spots.length - 1, 0)) };
}

/** Leaves out the places that aren't kept. */
export function keepSpots(
  { spots, at }: History,
  isKept: (place: Place) => boolean,
): History {
  const kept = (some: Spot[]) => some.filter(({ place }) => isKept(place));
  const before = kept(spots.slice(0, at + 1)).length;
  return { spots: kept(spots), at: Math.max(before - 1, 0) };
}

function latest(spots: Spot[], at: number): History {
  const dropped = Math.max(spots.length - LONGEST, 0);
  return { spots: spots.slice(dropped), at: at - dropped };
}

export function isSamePlace(one: Place, other: Place): boolean {
  return (
    isSameFile(one, other) &&
    one.line === other.line &&
    one.column === other.column
  );
}

function isSameFile(one: Place, other: Place): boolean {
  return one.repository === other.repository && one.path === other.path;
}
