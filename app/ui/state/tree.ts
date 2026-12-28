import { shownName } from "../../host/raw-name.ts";

export interface Row {
  kind: "folder" | "file";
  path: string;
  /** The last part of the path; of a joined folder, all its parts. */
  name: string;
  /** 1 for the rows at the repository's root. */
  level: number;
  /** The place among the rows in the same folder, from 1. */
  position: number;
  size: number;
  /** Of a file, always false. */
  open: boolean;
}

/** A part of the sorted paths: all those below one folder. */
interface Range {
  from: number;
  to: number;
}

type Open = Pick<ReadonlySet<string>, "has">;

/** The open folders that still hold any of the files, and the tree itself. */
export function foldersThere(
  open: ReadonlySet<string>,
  paths: string[],
): Set<string> {
  const there = new Set([""]);
  for (const path of paths) {
    for (
      let slash = path.indexOf("/");
      slash !== -1;
      slash = path.indexOf("/", slash + 1)
    ) {
      there.add(path.slice(0, slash));
    }
  }
  return new Set([...open].filter((folder) => there.has(folder)));
}

/**
 * The rows of a repository's tree, without what is inside closed folders. It
 * reads the paths only where a folder is open, so a large closed tree is cheap.
 * A folder with only one in it is joined with that, but not one of `sections`.
 */
export function treeRows(
  paths: string[],
  open: Open,
  sections: readonly string[] = [],
): Row[] {
  const rows: Row[] = [];
  function add(range: Range, start: number, level: number) {
    const { folders, files } = entriesIn(paths, range, start, sections);
    const size = folders.length + files.length;
    folders.forEach(({ path, ...below }, index) => {
      const row: Row = {
        kind: "folder",
        path,
        name: path.slice(start),
        level,
        position: index + 1,
        size,
        open: open.has(path),
      };
      rows.push(row);
      if (row.open) add(below, path.length + 1, level + 1);
    });
    files.forEach((path, index) => {
      rows.push({
        kind: "file",
        path,
        name: path.slice(start),
        level,
        position: folders.length + index + 1,
        size,
        open: false,
      });
    });
  }
  add({ from: 0, to: paths.length }, 0, 1);
  return rows;
}

function entriesIn(
  paths: string[],
  { from, to }: Range,
  start: number,
  sections: readonly string[],
) {
  const folders: (Range & { path: string })[] = [];
  const files: string[] = [];
  let index = from;
  while (index < to) {
    const path = pathAt(paths, index);
    const slash = path.indexOf("/", start);
    if (slash === -1) {
      files.push(path);
      index++;
    } else {
      const own = path.slice(0, slash);
      const end = endOfFolder(paths, `${own}/`, index, to);
      const folder = sections.includes(own)
        ? own
        : sharedFolder(path, pathAt(paths, end - 1));
      folders.push({ path: folder, from: index, to: end });
      index = end;
    }
  }
  return { folders, files };
}

/** The paths are sorted, so those below one folder follow each other. */
function endOfFolder(
  paths: string[],
  prefix: string,
  from: number,
  to: number,
): number {
  let inside = from;
  let outside = to;
  while (outside - inside > 1) {
    const middle = Math.floor((inside + outside) / 2);
    if (pathAt(paths, middle).startsWith(prefix)) inside = middle;
    else outside = middle;
  }
  return outside;
}

/** The deepest folder that holds both files, and so all those between them. */
function sharedFolder(first: string, last: string): string {
  let shared = 0;
  for (
    let slash = first.indexOf("/");
    slash !== -1 && last.startsWith(first.slice(0, slash + 1));
    slash = first.indexOf("/", slash + 1)
  ) {
    shared = slash;
  }
  return first.slice(0, shared);
}

/** Its callers keep `index` below the number of paths. */
function pathAt(paths: string[], index: number): string {
  return paths[index] as string;
}

/**
 * Opens or closes a folder, and with a joined one all that it joins: they stay
 * open when a new file splits them.
 */
export function toggled(
  open: ReadonlySet<string>,
  row: Pick<Row, "path" | "name" | "open">,
): Set<string> {
  const above = row.path.slice(0, row.path.length - row.name.length);
  const parts = row.name.split("/");
  const after = new Set(open);
  for (const count of parts.keys()) {
    const joined = above + parts.slice(0, count + 1).join("/");
    if (row.open) after.delete(joined);
    else after.add(joined);
  }
  return after;
}

/**
 * The row of a path that may have gone, or been joined or split: its own, else
 * the folder around it, else the folder that joins it, else the first row.
 */
export function rowOf(rows: Row[], path: string | undefined): number {
  if (path === undefined) return 0;
  const own = rows.findIndex((row) => row.path === path);
  if (own !== -1) return own;
  const around = rows.findLastIndex(
    (row) => row.kind === "folder" && path.startsWith(`${row.path}/`),
  );
  if (around !== -1) return around;
  return Math.max(
    rows.findIndex((row) => row.path.startsWith(`${path}/`)),
    0,
  );
}

/** The row a key moves to, or `undefined` for a key that doesn't move. */
export function rowAfterKey(
  rows: Row[],
  from: number,
  key: string,
): number | undefined {
  const last = rows.length - 1;
  const row = rows[from] as Row;
  switch (key) {
    case "ArrowDown":
      return Math.min(from + 1, last);
    case "ArrowUp":
      return Math.max(from - 1, 0);
    case "Home":
      return 0;
    case "End":
      return last;
    case "ArrowRight":
      return row.open ? from + 1 : from;
    case "ArrowLeft":
      return row.level === 1 ? from : folderAround(rows, from, row);
    default:
      return key.length === 1 ? rowStarting(rows, from, key) : undefined;
  }
}

function folderAround(rows: Row[], from: number, row: Row): number {
  return rows.findLastIndex(
    ({ level }, index) => index < from && level < row.level,
  );
}

function rowStarting(
  rows: Row[],
  from: number,
  letter: string,
): number | undefined {
  const starts = ({ name }: Row) =>
    shownName(name).toLowerCase().startsWith(letter.toLowerCase());
  const next = rows.findIndex((row, index) => index > from && starts(row));
  const found = next === -1 ? rows.findIndex(starts) : next;
  return found === -1 ? undefined : found;
}
