import { ChevronRight } from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { shownName } from "../host/raw-name.ts";
import {
  isShortcut,
  revealActive,
  rowsToDraw,
  useRowsInSight,
} from "./rows-in-sight.ts";
import { type Row, rowAfterKey, rowOf, treeRows } from "./state/tree.ts";

const ROW_HEIGHT = 25;
/** From the top of a row to the top of the next. */
const ROW_PITCH = 27;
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
  const drawn = rowsToDraw(
    rows.length,
    useRowsInSight(tree, ROW_PITCH),
    active,
  );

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
      title={shownName(row.path)}
    >
      {folder && <ChevronRight size={16} className="chevron" />}
      <span>{shownName(row.name)}</span>
    </div>
  );
}
