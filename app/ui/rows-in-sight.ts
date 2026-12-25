import {
  type KeyboardEvent,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

const ROWS_BEYOND_SIGHT = 10;

/**
 * Which rows of a list can be seen, and some more around them. The rows are
 * `pitch` apart, and the nearest `.scrolls-rows` around the list scrolls them.
 */
export function useRowsInSight(
  list: RefObject<HTMLElement | null>,
  pitch: number,
) {
  const [inSight, setInSight] = useState({ first: 0, end: 0 });

  useLayoutEffect(() => {
    const drawn = list.current as HTMLElement;
    const scroller = scrollerOf(drawn);
    const measure = () => {
      const top =
        scroller.getBoundingClientRect().top -
        drawn.getBoundingClientRect().top;
      const first = Math.max(Math.floor(top / pitch) - ROWS_BEYOND_SIGHT, 0);
      const end =
        Math.ceil((top + scroller.clientHeight) / pitch) + ROWS_BEYOND_SIGHT;
      setInSight((held) =>
        held.first === first && held.end === end ? held : { first, end },
      );
    };
    const whatMovesIt = [scroller, ...scroller.children];
    const sizes = new ResizeObserver(measure);
    for (const each of whatMovesIt) sizes.observe(each);
    scroller.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      sizes.disconnect();
      scroller.removeEventListener("scroll", measure);
    };
  }, [list, pitch]);

  return inSight;
}

/** The rows in sight, in order, and the active one wherever it is. */
export function rowsToDraw(
  count: number,
  { first, end }: { first: number; end: number },
  active: number,
): number[] {
  const drawn = Array.from(
    { length: Math.min(end, count) - first },
    (_, index) => first + index,
  );
  if (active < first) return [active, ...drawn];
  if (active >= end) return [...drawn, active];
  return drawn;
}

export const scrollerOf = (list: HTMLElement) =>
  list.closest(".scrolls-rows") as HTMLElement;

/**
 * Rows that come in above it don't move the active row, if it is in sight, or
 * else the first row that is.
 */
export function useKeptPlace(
  list: RefObject<HTMLElement | null>,
  pitch: number,
  shown: {
    rows: { key: string }[];
    /** Of the rows to keep in place, by their key. */
    indexes: ReadonlyMap<string, number>;
    active: number;
  },
): void {
  const { rows, indexes, active } = shown;
  const before = useRef(rows);
  useLayoutEffect(() => {
    const scroller = scrollerOf(list.current as HTMLElement);
    const held = before.current;
    before.current = rows;
    const first = Math.floor(scroller.scrollTop / pitch);
    const end = (scroller.scrollTop + scroller.clientHeight) / pitch;
    const activeKey = rows[active]?.key;
    const wasActive = held.findIndex(({ key }) => key === activeKey);
    const isActiveInSight = wasActive >= first && wasActive < end;
    const watched = isActiveInSight ? wasActive : first;
    const now = indexes.get(held[watched]?.key ?? "");
    if (now !== undefined) {
      scroller.scrollTop += (now - watched) * pitch;
    }
  }, [list, pitch, rows, indexes, active]);
}

export function revealActive(list: RefObject<HTMLElement | null>): void {
  const row = list.current?.querySelector(".active");
  row?.scrollIntoView({ block: "nearest" });
}

export const isShortcut = ({ metaKey, ctrlKey, altKey }: KeyboardEvent) =>
  metaKey || ctrlKey || altKey;
