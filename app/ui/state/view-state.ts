import {
  MOST_SAVED_FOLDERS,
  MOST_SAVED_TABS,
  type OpenFile,
  type SavedPlace,
  type SavedTree,
  type ViewState,
} from "../../host/contract.ts";
import { type History, latest, type Spot, visit } from "./history.ts";
import { isMarkdown } from "./markdown.ts";
import {
  openLasting,
  openTemporary,
  type Tab,
  type TabsState,
  tabId,
} from "./tabs.ts";

/** What a workspace has open, and the ways back and forward from there. */
export interface View {
  tabs: TabsState;
  history: History;
  spotOf: (file: OpenFile) => Spot;
  sidebar: {
    shown: boolean;
    scrollTop: () => number;
    repositories: OpenTrees[];
  };
  sourceHasFocus: boolean;
}

/** The open folders of a repository. A tree itself is its folder `""`. */
interface OpenTrees {
  id: string;
  files: ReadonlySet<string>;
  libraries: ReadonlySet<string>;
}

export interface Restored
  extends Pick<View, "tabs" | "history">,
    Pick<ViewState, "sidebar" | "sourceHasFocus"> {
  /** Where each tab was left. */
  spots: Spot[];
}

export const nothingOpen: ViewState = {
  format: 1,
  tabs: [],
  active: null,
  history: { places: [], at: -1 },
  sidebar: { shown: true, scrollTop: 0, repositories: {} },
  sourceHasFocus: false,
};

/** Of more tabs than a state holds, the oldest are left out, never the open one. */
export function viewStateOf(view: View): ViewState {
  const { tabs, history, spotOf, sidebar, sourceHasFocus } = view;
  const { selected } = tabs;
  const excess = tabs.tabs.length - MOST_SAVED_TABS;
  const oldest = tabs.tabs
    .filter(({ id }) => id !== selected)
    .slice(0, Math.max(excess, 0));
  const kept = tabs.tabs.filter((tab) => !oldest.includes(tab));
  const active = kept.findIndex(({ id }) => id === selected);
  return {
    format: 1,
    tabs: kept.map((tab) => ({
      ...savedPlaceOf(spotOf(tab)),
      lasting: tab.lasting,
    })),
    active: active === -1 ? null : active,
    history: { places: history.spots.map(savedPlaceOf), at: history.at },
    sidebar: {
      shown: sidebar.shown,
      scrollTop: savedTop(sidebar.scrollTop()),
      repositories: Object.fromEntries(
        sidebar.repositories
          .filter(({ files, libraries }) => files.size + libraries.size > 0)
          .map(({ id, files, libraries }) => [
            id,
            { files: savedTree(files), libraries: savedTree(libraries) },
          ]),
      ),
    },
    sourceHasFocus,
  };
}

/** While it bounces at its top, a view on macOS is scrolled above it. */
const savedTop = (scrollTop: number) => Math.max(scrollTop, 0);

function savedTree(open: ReadonlySet<string>): SavedTree {
  const folders = [...open].filter((folder) => folder !== "");
  return { open: open.has(""), folders: folders.slice(-MOST_SAVED_FOLDERS) };
}

export function openIn({ open, folders }: SavedTree): Set<string> {
  return new Set([...(open ? [""] : []), ...folders]);
}

/** Whether the tree itself is open is for `now` to say, if it was touched. */
export function joinedFolders(
  before: SavedTree,
  now: ReadonlySet<string> | undefined,
): Set<string> {
  const open = now?.has("") ?? before.open;
  return new Set([...openIn({ ...before, open }), ...(now ?? [])]);
}

function savedPlaceOf(spot: Spot): SavedPlace {
  const { place, anchor, scrollTop, view, topLine, installedCopy } = spot;
  return {
    ...place,
    ...(anchor && { anchor }),
    ...(scrollTop !== undefined && { scrollTop: savedTop(scrollTop) }),
    view: view ?? "source",
    ...(topLine !== undefined && { topLine }),
    ...(installedCopy && { installedCopy }),
  };
}

export function restored(state: ViewState): Restored {
  const tabs = state.tabs.map(
    ({ repository, path, lasting }): Tab => ({
      id: tabId({ repository, path }),
      repository,
      path,
      lasting,
      waits: true,
    }),
  );
  const { places, at } = state.history;
  return {
    tabs: { tabs, selected: tabs[state.active ?? -1]?.id },
    history: { spots: places.map(spotFrom), at },
    spots: state.tabs.map(({ lasting: _, ...place }) => spotFrom(place)),
    sidebar: state.sidebar,
    sourceHasFocus: state.sourceHasFocus,
  };
}

function spotFrom(saved: SavedPlace): Spot {
  const { anchor, scrollTop, view, topLine, installedCopy, ...place } = saved;
  return {
    place,
    anchor,
    scrollTop,
    view: isMarkdown(place.path) ? (view ?? viewBefore(saved)) : "source",
    topLine,
    installedCopy,
  };
}

/** Before a tab had a view, a Markdown file left at its start was a page. */
const viewBefore = ({ line, column, scrollTop }: SavedPlace) =>
  line === 0 && column === 0 && scrollTop === 0 ? "page" : "source";

/** What was opened before the state came, as if it was opened after it. */
export function joinedTabs(before: TabsState, now: TabsState): TabsState {
  const { tabs, selected } = now.tabs.reduce(
    (held, tab) => (tab.lasting ? openLasting : openTemporary)(held, tab),
    before,
  );
  return { tabs, selected: now.selected ?? selected };
}

/**
 * The ways back lead over the tab that was open. A way forward from what was
 * opened is newer than one that was saved, so it takes its place.
 */
export function joinedHistory(before: Restored, now: History): History {
  const { selected } = before.tabs;
  const left = before.spots.find(({ place }) => tabId(place) === selected);
  const { spots, at } = now.spots
    .slice(0, now.at + 1)
    .reduce(
      (held, to, index) => visit(held, index === 0 ? left : undefined, to),
      before.history,
    );
  const after = now.spots.slice(now.at + 1);
  return after.length === 0
    ? { spots, at }
    : latest([...spots.slice(0, at + 1), ...after], at);
}
