import { ChevronRight } from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { type Row, rowAfterKey, rowOf, treeRows } from "./state/tree.ts";

const ROW_HEIGHT = 25;
/** From the top of a row to the top of the next. */
const ROW_PITCH = 27;
const ROWS_BEYOND_SIGHT = 10;
const INDENT = 18;
/** What a deep row keeps, however far it would be indented. */
const NARROWEST_ROW = 96;

interface FileTreeProps {
  label: string;
  paths: string[];
  open: ReadonlySet<string>;
  /** Folders at the root that aren't joined with the one folder in them. */
  sections?: readonly string[];
  /** The path of the file in the tab shown. */
  selected: string | undefined;
  onToggle: (folder: Row) => void;
  onOpen: (path: string, lasting: boolean) => void;
}

/** A repository's folders and files. Only the rows in sight are drawn. */
export function FileTree(props: FileTreeProps) {
  const { label, paths, open, sections, selected } = props;
  const id = useId();
  const tree = useRef<HTMLDivElement>(null);
  const [reached, setReached] = useState<string>();
  const rows = useMemo(
    () => treeRows(paths, open, sections),
    [paths, open, sections],
  );
  const sought = reached ?? selected;
  const active = useMemo(() => rowOf(rows, sought), [rows, sought]);
  const drawn = rowsToDraw(rows.length, useRowsInSight(tree), active);

  return (
    <div
      ref={tree}
      role="tree"
      aria-label={label}
      aria-activedescendant={`${id}-${active}`}
      tabIndex={0}
      className="tree"
      style={{ height: rows.length * ROW_PITCH }}
      onFocus={(event) => {
        if (event.target.matches(":focus-visible")) revealActive(tree);
      }}
      onMouseDown={(event) => {
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
      }}
      {...handlers(props, rows, active, (row) => {
        flushSync(() => setReached(row.path));
        revealActive(tree);
      })}
    >
      {drawn.map((index) => {
        const row = rows[index] as Row;
        return (
          <TreeRow
            key={row.path}
            id={`${id}-${index}`}
            row={row}
            index={index}
            active={index === active}
            selected={row.path === selected}
          />
        );
      })}
    </div>
  );
}

/** The rows in sight, in order, and the active one wherever it is. */
function rowsToDraw(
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

function revealActive(tree: RefObject<HTMLElement | null>): void {
  const row = tree.current?.querySelector(".active");
  row?.scrollIntoView({ block: "nearest" });
}

const isShortcut = ({ metaKey, ctrlKey, altKey }: KeyboardEvent) =>
  metaKey || ctrlKey || altKey;

function handlers(
  { onToggle, onOpen }: FileTreeProps,
  rows: Row[],
  active: number,
  reach: (row: Row) => void,
) {
  function use(row: Row, lasting: boolean) {
    if (row.kind === "folder") onToggle(row);
    else onOpen(row.path, lasting);
  }

  function rowUnder(event: MouseEvent): Row | undefined {
    const drawn = (event.target as Element).closest<HTMLElement>("[data-row]");
    return rows[Number(drawn?.dataset.row)];
  }

  return {
    onKeyDown(event: KeyboardEvent) {
      if (isShortcut(event)) return;
      const row = rows[active] as Row;
      const turn = row.open ? "ArrowLeft" : "ArrowRight";
      if (event.key === "Enter" || event.key === " ") {
        reach(row);
        use(row, event.key === "Enter");
      } else if (row.kind === "folder" && event.key === turn) {
        reach(row);
        onToggle(row);
      } else {
        const next = rows[rowAfterKey(rows, active, event.key) ?? -1];
        if (!next) return;
        reach(next);
      }
      event.preventDefault();
    },
    onClick(event: MouseEvent) {
      const row = rowUnder(event);
      if (!row) return;
      reach(row);
      use(row, false);
    },
    onDoubleClick(event: MouseEvent) {
      const row = rowUnder(event);
      if (row?.kind === "file") onOpen(row.path, true);
    },
  };
}

function TreeRow(props: {
  id: string;
  row: Row;
  index: number;
  active: boolean;
  selected: boolean;
}) {
  const { id, row, index, active, selected } = props;
  const folder = row.kind === "folder";
  return (
    <div
      id={id}
      role="treeitem"
      aria-level={row.level}
      aria-posinset={row.position}
      aria-setsize={row.size}
      aria-expanded={folder ? row.open : undefined}
      aria-selected={folder ? undefined : selected}
      tabIndex={-1}
      data-row={index}
      className={active ? "tree-row active" : "tree-row"}
      style={{
        top: index * ROW_PITCH,
        height: ROW_HEIGHT,
        left: `min(${row.level * INDENT}px, 100% - ${NARROWEST_ROW}px)`,
      }}
      title={row.path}
    >
      {folder && <ChevronRight size={16} className="chevron" />}
      <span>{row.name}</span>
    </div>
  );
}

function useRowsInSight(tree: RefObject<HTMLElement | null>) {
  const [inSight, setInSight] = useState({ first: 0, end: 0 });

  useLayoutEffect(() => {
    const drawn = tree.current as HTMLElement;
    const trees = drawn.closest(".sidebar-trees") as HTMLElement;
    const measure = () => {
      const top =
        trees.getBoundingClientRect().top - drawn.getBoundingClientRect().top;
      const first = Math.max(
        Math.floor(top / ROW_PITCH) - ROWS_BEYOND_SIGHT,
        0,
      );
      const end =
        Math.ceil((top + trees.clientHeight) / ROW_PITCH) + ROWS_BEYOND_SIGHT;
      setInSight((held) =>
        held.first === first && held.end === end ? held : { first, end },
      );
    };
    const whatMovesIt = [trees, ...trees.children];
    const sizes = new ResizeObserver(measure);
    for (const each of whatMovesIt) sizes.observe(each);
    trees.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      sizes.disconnect();
      trees.removeEventListener("scroll", measure);
    };
  }, [tree]);

  return inSight;
}
