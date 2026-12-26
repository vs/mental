import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useId,
} from "react";
import { flushSync } from "react-dom";
import {
  isShortcut,
  revealActive,
  rowsToDraw,
  scrollerOf,
  useRowsInSight,
} from "./rows-in-sight.ts";

/** What each row has on its element. */
export interface PlacedRow {
  id: string;
  "data-row": number;
  style: CSSProperties;
}

/**
 * A list of options, of which only the rows in sight are drawn. The nearest
 * `.scrolls-rows` scrolls it, and its active option has the class `active`.
 */
export function RowList(props: {
  list: RefObject<HTMLDivElement | null>;
  label: string;
  isBusy?: boolean;
  count: number;
  /** From the top of a row to the top of the next. */
  pitch: number;
  /** -1 while no row can be active. */
  active: number;
  drawRow: (index: number, placed: PlacedRow) => ReactNode;
  /** The row a key moves to, if it moves. */
  rowAfterKey: (key: string, page: number) => number | undefined;
  onReach: (index: number) => void;
  onOpen: (index: number) => void;
}) {
  const { label, isBusy, rowAfterKey, onReach, onOpen } = props;
  const { list, count, pitch, active, drawRow } = props;
  const id = useId();
  const inSight = useRowsInSight(list, pitch);

  function move(event: KeyboardEvent<HTMLElement>) {
    if (isShortcut(event)) return;
    if (event.key === "Enter") onOpen(active);
    const { clientHeight } = scrollerOf(event.currentTarget);
    const page = Math.max(Math.floor(clientHeight / pitch) - 1, 1);
    const next = rowAfterKey(event.key, page);
    if (next === undefined) return;
    event.preventDefault();
    onReach(next);
  }

  return (
    <div
      ref={list}
      role="listbox"
      aria-label={label}
      aria-busy={isBusy}
      aria-activedescendant={active < 0 ? undefined : `${id}-${active}`}
      tabIndex={0}
      className="row-list"
      style={{ height: count * pitch }}
      onKeyDown={move}
      onMouseDown={(event) => {
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
      }}
      onClick={(event: MouseEvent) => {
        const row = (event.target as Element).closest<HTMLElement>(
          "[data-row]",
        );
        if (row) onOpen(Number(row.dataset.row));
      }}
    >
      {active >= 0 &&
        rowsToDraw(count, inSight, active).map((index) =>
          drawRow(index, {
            id: `${id}-${index}`,
            "data-row": index,
            style: { top: index * pitch, height: pitch },
          }),
        )}
    </div>
  );
}

/** Makes a row the active one with `set`, and brings it into sight. */
export function reachRow(
  list: RefObject<HTMLElement | null>,
  set: () => void,
): void {
  flushSync(set);
  revealActive(list);
}
