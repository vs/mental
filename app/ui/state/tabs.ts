import type { Repository } from "../../host/contract.ts";
import { shownName } from "../../host/raw-name.ts";

export interface OpenFile {
  repository: string;
  /** Relative to the repository; of a library's file, absolute. */
  path: string;
}

export interface Tab extends OpenFile {
  id: string;
  /** The next file opened with one click takes the place of a tab that isn't. */
  lasting: boolean;
}

export interface TabsState {
  tabs: Tab[];
  selected: string | undefined;
}

export const noTabs: TabsState = { tabs: [], selected: undefined };

export function tabId({ repository, path }: OpenFile): string {
  return `${repository}:${path}`;
}

export function isLibraryFile({ path }: Pick<OpenFile, "path">): boolean {
  return path.startsWith("/");
}

export function openTemporary(state: TabsState, file: OpenFile): TabsState {
  const id = tabId(file);
  if (state.tabs.some((tab) => tab.id === id)) {
    return { ...state, selected: id };
  }
  const { repository, path } = file;
  const opened = { id, repository, path, lasting: false };
  const replaced = state.tabs.findIndex(({ lasting }) => !lasting);
  return {
    tabs:
      replaced === -1
        ? [...state.tabs, opened]
        : state.tabs.with(replaced, opened),
    selected: id,
  };
}

export function openLasting(state: TabsState, file: OpenFile): TabsState {
  const id = tabId(file);
  const { repository, path } = file;
  const opened = { id, repository, path, lasting: true };
  const held = state.tabs.findIndex((tab) => tab.id === id);
  return {
    tabs: held === -1 ? [...state.tabs, opened] : state.tabs.with(held, opened),
    selected: id,
  };
}

export function closeTab(state: TabsState, id: string): TabsState {
  const closed = state.tabs.findIndex((tab) => tab.id === id);
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  if (state.selected !== id) return { ...state, tabs };
  return { tabs, selected: (tabs[closed] ?? tabs.at(-1))?.id };
}

/** Closes the tabs that aren't kept. */
export function keepTabs(
  state: TabsState,
  isKept: (tab: Tab) => boolean,
): TabsState {
  return state.tabs
    .filter((tab) => !isKept(tab))
    .reduce((left, { id }) => closeTab(left, id), state);
}

/** The last part of a path, as the page shows it. */
export function fileName(path: string): string {
  return shownName(path.slice(path.lastIndexOf("/") + 1));
}

/** The style of .tab-detail makes room for as many of the widest characters. */
const LONGEST_DETAIL = 32;
/** A folder, or a part of one whose name is long. */
const PIECE = /\/*[^/]{1,24}/gu;
/** No path holds it, so it marks where one starts and ends. */
const EDGE = "\0";

/** Cuts a long detail to the shortest part that none of the others has. */
export function shortDetail(detail: string, others: string[]): string {
  if (detail.length <= LONGEST_DETAIL) return detail;
  const marked = others.map((other) => EDGE + other + EDGE);
  const pieces = Array.from(detail.matchAll(PIECE), ([piece]) => piece);
  for (const part of partsOf(pieces)) {
    if (!marked.some((other) => other.includes(part.marked))) return part.shown;
  }
  return detail;
}

/** Gives every part of a path but the whole, the shortest first. */
function* partsOf(pieces: string[]) {
  for (let size = 1; size < pieces.length; size += 1) {
    for (let start = 0; start + size <= pieces.length; start += 1) {
      const part = pieces.slice(start, start + size).join("");
      const next = pieces[start + size];
      const [from, before] = start === 0 ? [EDGE, ""] : ["", "…"];
      const [to, after] = next
        ? ["", next.startsWith("/") ? "/…" : "…"]
        : [EDGE, ""];
      yield { marked: from + part + to, shown: before + part + after };
    }
  }
}

type Named = Pick<Repository, "name" | "path">;

/**
 * A repository's name, or, if another one's looks or sounds the same, the
 * shortest end of its path that no other of that name has.
 */
export function labelOf({ name, path }: Named, repositories: Named[]): string {
  const namesakes = repositories.filter(
    (each) => each.path !== path && folded(each.name) === folded(name),
  );
  if (namesakes.length === 0) return name;
  const taken = new Set(namesakes.flatMap((each) => endsOf(folded(each.path))));
  return endsOf(path).find((end) => !taken.has(folded(end))) ?? path;
}

const folded = (text: string) => text.toLowerCase().normalize("NFC");

/** The shortest first. */
function endsOf(path: string): string[] {
  const folders = path.split("/").filter(Boolean);
  return folders.map((_, index) => folders.slice(-1 - index).join("/"));
}

/** With those of the same name called by the ends of their paths. */
export const toldApart = (repositories: Repository[]): Repository[] =>
  repositories.map((each) => ({ ...each, name: labelOf(each, repositories) }));

/** What each repository is called, by its id. */
export type Labels = ReadonlyMap<string, string>;

export const labelsOf = (repositories: Repository[]): Labels =>
  new Map(repositories.map(({ id, name }) => [id, name]));
