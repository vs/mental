import {
  MOST_SAVED_PLACES,
  type OpenFile,
  type Place,
  type SavedPlace,
} from "../../host/contract.ts";

export type Point = Pick<Place, "line" | "column">;

/** A place, and how the view shows it. */
export interface Spot {
  place: Place;
  /** The source, unless it says the page. */
  view?: SavedPlace["view"];
  /** Where the selection starts that ends at the place, if there is one. */
  anchor?: Point | undefined;
  /** Of the source. Without it, `topLine` tells where that is scrolled to. */
  scrollTop?: number | undefined;
  /**
   * The line at the top of the view, and how far within it. Without it, the
   * source puts the place's line in its middle, and a page is at its start.
   */
  topLine?: number | undefined;
  /** The anchor of a heading that a page goes to once it is read. */
  heading?: string | undefined;
  /**
   * The text the place was left in. Without it, as for a file whose text is too
   * large to keep with each place, the place is in the text that the file has.
   */
  content?: { text: string } | undefined;
  /** For a place found through an installed copy, the declaration there. */
  installedCopy?: Place | null | undefined;
}

/** The places that the user came to, and which one the user is at. */
export interface History {
  spots: Spot[];
  /** -1 before the first. */
  at: number;
}

export const noHistory: History = { spots: [], at: -1 };

/**
 * Records that the user came from one place, or from no file, to another, and
 * forgets what was forward.
 */
export function visit(
  history: History,
  from: Spot | undefined,
  to: Spot,
): History {
  const last = from ?? history.spots[history.at];
  if (last && isSameSpot(last, to) && isAtSameTop(last, to)) return history;
  const { spots, at } = leave(history, from);
  const reached = [...spots.slice(0, at + 1), to];
  return latest(reached, reached.length - 1);
}

/**
 * Keeps where the user is now, before it is left. A file that the user didn't
 * come to, but that showed once another was closed, goes between the places
 * around it, unless it shows the next one.
 */
export function leave(history: History, now: Spot | undefined): History {
  if (!now) return history;
  const { spots, at } = history;
  const left = sharingContent(now, spots);
  const [current, next] = [spots[at], spots[at + 1]];
  if (current && isSameFile(current.place, now.place)) {
    return { spots: spots.with(at, left), at };
  }
  if (next && isSameSpot(next, now)) {
    return { spots: spots.with(at + 1, left), at: at + 1 };
  }
  return latest(spots.toSpliced(at + 1, 0, left), at + 1);
}

/** Each reading of a file makes a copy of its text; the steps keep only one. */
function sharingContent(now: Spot, spots: Spot[]): Spot {
  const equal = spots.find(
    ({ place, content }) =>
      content &&
      isSameFile(place, now.place) &&
      content.text === now.content?.text,
  );
  return equal ? { ...now, content: equal.content } : now;
}

/** The history one place back, if there is one. From no file, the last left. */
export function back(
  history: History,
  now: Spot | undefined,
): History | undefined {
  return step(leave(history, now), now ? -1 : 0);
}

/** The history one place forward, if there is one. */
export function forward(
  history: History,
  now: Spot | undefined,
): History | undefined {
  return step(leave(history, now), 1);
}

function step({ spots, at }: History, by: number): History | undefined {
  return spots[at + by] && { spots, at: at + by };
}

/**
 * Leaves out the places that aren't kept. Equal ones that then meet become one,
 * or going from one to the other would show no change.
 */
export function keepSpots(
  history: History,
  now: Spot | undefined,
  isKept: (place: Place) => boolean,
): History {
  if (history.spots.every(({ place }) => isKept(place))) return history;
  const { spots, at } = leave(history, now);
  const kept = (some: Spot[]) =>
    some
      .filter(({ place }) => isKept(place))
      .filter((spot, index, all) => {
        const before = all[index - 1];
        return !before || !isSameSpot(before, spot);
      });
  return { spots: kept(spots), at: kept(spots.slice(0, at + 1)).length - 1 };
}

/** Without the oldest places above the limit. */
export function latest(spots: Spot[], at: number): History {
  const dropped = Math.max(spots.length - MOST_SAVED_PLACES, 0);
  return { spots: spots.slice(dropped), at: at - dropped };
}

const isPage = ({ view }: Spot) => view === "page";

const isSameSpot = (one: Spot, other: Spot) =>
  isSamePlace(one.place, other.place) && isPage(one) === isPage(other);

/** In a page the user has no cursor, but is where it is scrolled to. */
const isAtSameTop = (one: Spot, other: Spot) =>
  !isPage(one) || (one.topLine ?? 0) === (other.topLine ?? 0);

export function isSamePlace(one: Place, other: Place): boolean {
  return (
    isSameFile(one, other) &&
    one.line === other.line &&
    one.column === other.column
  );
}

export function isSameFile(one: OpenFile, other: OpenFile): boolean {
  return one.repository === other.repository && one.path === other.path;
}
