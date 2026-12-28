import { useEffect, useEffectEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type {
  FileContent,
  Host,
  HostError,
  Libraries,
  OpenFile,
  Payload,
  Reply,
  Repository,
  SavedTree,
  Workspace,
} from "../host/contract.ts";
import { useAnswers } from "./answers.ts";
import type { SidebarState } from "./sidebar-state.ts";
import type { SourceFocus } from "./source-focus.ts";
import type { Spot } from "./state/history.ts";
import {
  changesLanguages,
  changesLibraries,
  libraryFiles,
} from "./state/libraries.ts";
import { isMarkdown } from "./state/markdown.ts";
import {
  closeTab,
  isLibraryFile,
  keepTabs,
  noTabs,
  openLasting,
  openTemporary,
  type Tab,
  type TabsState,
  tabId,
} from "./state/tabs.ts";
import { foldersThere, type Row, toggled } from "./state/tree.ts";
import {
  joinedFolders,
  joinedTabs,
  type Restored,
} from "./state/view-state.ts";
import { useViewState } from "./view-state.ts";
import { useVisits } from "./visits.ts";

/** How long the open tab can hold back the lists in the sidebar. */
const TAB_LIMIT_MS = 1_000;

type FolderRow = Pick<Row, "path" | "name" | "open">;

const nothingOpen: ReadonlySet<string> = new Set();

/** What is left and found again with the tabs. */
interface LeftPlace {
  sidebar: SidebarState;
  sourceFocus: SourceFocus;
}

export type OpenFiles = ReturnType<typeof useOpenFiles>;

/** The files in the sidebar and in tabs, kept as they are on disk. */
export function useOpenFiles(
  host: Host,
  shown: Workspace | undefined,
  listWorkspaces: () => void,
  place: LeftPlace,
) {
  const lists = useLists(host);
  const { listings, libraries } = lists;
  const { readChanged, forgetContents, keepFiles, ...tabs } = useSavedTabs(
    host,
    shown,
    lists,
    place,
  );
  const refresh = useDisk(host, shown, listWorkspaces, {
    ...lists,
    readChanged,
    forgetContents,
    keepFiles,
  });
  const restoredLists = useRestoredLists(
    lists,
    shown?.repositories ?? [],
    place.sidebar.place.key,
    !tabs.selected || tabs.contents.has(tabs.selected.id),
  );

  return {
    ...tabs,
    listings,
    libraries,
    restoredLists,
    toggleRepository(repository: string): void {
      if (!listings.isOpen(repository)) {
        refresh(repository);
        listWorkspaces();
      }
      listings.toggle(repository);
    },
    refresh,
  };
}

/** Follows what changes on disk. Returns what lists and reads a repository. */
function useDisk(
  host: Host,
  shown: Workspace | undefined,
  listWorkspaces: () => void,
  held: Lists &
    Pick<
      ReturnType<typeof useSavedTabs>,
      "readChanged" | "forgetContents" | "keepFiles"
    >,
) {
  const { listings, libraries, readChanged, forgetContents, keepFiles } = held;

  function followChange(change: Payload<"files.changed">): void {
    const { repository, paths } = change;
    readChanged(change);
    if (paths.some(changesLanguages)) listWorkspaces();
    if (!listings.isOpen(repository)) return;
    listings.list(repository);
    if (paths.some(changesLibraries)) libraries.listIfOpen(repository);
  }

  function showUnwatched(end: Payload<"files.unwatched">): void {
    listings.showError(end.repository, end.error);
    listWorkspaces();
  }

  function listAndRead(repository: string): void {
    listings.list(repository);
    libraries.listIfOpen(repository);
    readChanged({ repository, paths: [""] });
  }

  /** For a repository whose folder or trust can be another one now. */
  function relist(repository: string): void {
    libraries.dropAnswer(repository);
    if (listings.wasAsked(repository)) listAndRead(repository);
    else readChanged({ repository, paths: [""] });
  }

  function followWorkspaces(change: Payload<"workspace.changed">): void {
    for (const repository of change.dropped) {
      listings.forget(repository);
      libraries.forget(repository);
      forgetContents(repository);
    }
    for (const repository of change.located) {
      relist(repository);
      keepFiles((file) => !isLibraryFileOf(repository, file));
    }
  }
  useHostEvents(host, followChange, showUnwatched, followWorkspaces);
  useTrustGiven(shown?.repositories, relist);
  return listAndRead;
}

function useLists(host: Host) {
  const listings = useFolders(
    (repository) => host.request("files.list", { repository }),
    sameList,
    (paths) => paths,
  );
  const libraries = useFolders(
    (repository) => host.request("libraries.list", { repository }),
    sameLibraries,
    // With a problem, some can be missing that are there.
    ({ found, problems }) =>
      problems.length > 0 ? [] : libraryFiles(found).paths,
  );
  return { listings, libraries };
}

type Lists = ReturnType<typeof useLists>;

/**
 * Lists the repositories that were open at the start, once the open tab is read
 * or takes too long. Tells whether all that are open are asked for, and listed.
 */
function useRestoredLists(
  { listings, libraries }: Lists,
  repositories: Repository[],
  place: string,
  isTabRead: boolean,
) {
  const [askedIn, setAskedIn] = useState<string>();
  const areAsked = askedIn === place;
  const open = repositories.filter(
    ({ id, state }) => state === "present" && listings.isOpen(id),
  );
  useEffect(() => {
    const limit = isTabRead ? 0 : TAB_LIMIT_MS;
    const wait = setTimeout(() => setAskedIn(place), limit);
    return () => clearTimeout(wait);
  }, [place, isTabRead]);
  useEffect(() => {
    if (!areAsked) return;
    for (const { id } of open) {
      listings.listOnceOpen(id);
      libraries.listOnceOpen(id);
    }
  });
  const areListed = open.every(
    ({ id }) => listings.isListed(id) && libraries.isListed(id),
  );
  return { areAsked, areListed };
}

function useHostEvents(
  host: Host,
  followChange: (change: Payload<"files.changed">) => void,
  showUnwatched: (end: Payload<"files.unwatched">) => void,
  followWorkspaces: (change: Payload<"workspace.changed">) => void,
): void {
  const onChanged = useEffectEvent(followChange);
  const onUnwatched = useEffectEvent(showUnwatched);
  const onWorkspaces = useEffectEvent(followWorkspaces);
  useEffect(() => {
    const stops = [
      host.on("files.changed", (change) => onChanged(change)),
      host.on("files.unwatched", (end) => onUnwatched(end)),
      host.on("workspace.changed", (change) => onWorkspaces(change)),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [host]);
}

/** Trust given in time, or stored after its request was given up. */
function useTrustGiven(
  repositories: Repository[] | undefined,
  onTrusted: (repository: string) => void,
): void {
  const untrusted = useRef(new Set<string>());
  const tell = useEffectEvent(onTrusted);
  useEffect(() => {
    for (const { id, trusted } of repositories ?? []) {
      if (!trusted) untrusted.current.add(id);
      else if (untrusted.current.delete(id)) tell(id);
    }
  }, [repositories]);
}

/** A list per repository, and which folders are open in the tree of it. */
function useFolders<T>(
  request: (repository: string) => Promise<Reply<T>>,
  same: (one: T, other: T) => boolean,
  /** The files in it, or none if that can't be told. */
  pathsOf: (value: T) => string[],
) {
  const { answers, ask, isAsked, keepOnly } = useAnswers<T>(same);
  const { forget, ...folders } = useOpenFolders((repository) => {
    const { value } = answers.get(repository) ?? {};
    return value ? pathsOf(value) : [];
  });
  const { isOpen } = folders;

  function list(repository: string): void {
    ask(repository, () => request(repository));
  }

  function dropAnswer(repository: string): void {
    keepOnly((id) => id !== repository);
  }

  return {
    ...folders,
    answers,
    list,
    /** Asked in turn, or a list on its way would hide the error. */
    showError(repository: string, error: HostError): void {
      ask(repository, async () => ({ ok: false, error }));
    },
    listIfOpen(repository: string): void {
      if (isOpen(repository)) list(repository);
    },
    listOnceOpen(repository: string): void {
      if (isOpen(repository) && !isAsked(repository)) list(repository);
    },
    isListed: (repository: string) =>
      !isOpen(repository) || answers.has(repository),
    /** Also when the first answer is still on its way, or it was closed. */
    wasAsked: (repository: string) =>
      isOpen(repository) || answers.has(repository),
    dropAnswer,
    forget(repository: string): void {
      dropAnswer(repository);
      forget(repository);
    },
  };
}

type FoldersOf = ReadonlyMap<string, ReadonlySet<string>>;

const openIn = (folders: FoldersOf, repository: string) =>
  folders.get(repository) ?? nothingOpen;

/** `filesOf` tells what a repository has now, and nothing until it is known. */
function useOpenFolders(filesOf: (repository: string) => string[]) {
  const [foldersOf, setFoldersOf] = useState<FoldersOf>(new Map());
  /** Those restored, whose folders can be gone by now. */
  const unchecked = useRef(new Set<string>());

  /** The tree itself is its folder `""`. */
  function openFolders(repository: string): ReadonlySet<string> {
    return openIn(foldersOf, repository);
  }

  function isOpen(repository: string): boolean {
    return openFolders(repository).has("");
  }

  function toggleFolder(repository: string, folder: FolderRow): void {
    setFoldersOf((held) => {
      const open = openIn(held, repository);
      return new Map(held).set(repository, toggled(open, folder));
    });
  }

  useEffect(() => {
    for (const repository of unchecked.current) {
      const paths = filesOf(repository);
      if (paths.length === 0) continue;
      unchecked.current.delete(repository);
      setFoldersOf((held) => {
        const open = openIn(held, repository);
        return new Map(held).set(repository, foldersThere(open, paths));
      });
    }
  });

  return {
    openFolders,
    isOpen,
    toggleFolder,
    toggle(repository: string): void {
      const open = isOpen(repository);
      toggleFolder(repository, { path: "", name: "", open });
    },
    restore(repository: string, before: SavedTree): void {
      unchecked.current.add(repository);
      setFoldersOf((held) => {
        const open = joinedFolders(before, held.get(repository));
        return new Map(held).set(repository, open);
      });
    },
    forget(repository: string): void {
      setFoldersOf(
        (held) => new Map([...held].filter(([id]) => id !== repository)),
      );
    },
  };
}

/** The tabs, as they were left at the start with all that is around them. */
function useSavedTabs(
  host: Host,
  shown: Workspace | undefined,
  { listings, libraries }: Lists,
  { sidebar, sourceFocus }: LeftPlace,
) {
  const { restore, history, ...tabs } = useTabs(host, shown);
  const { keepFiles, spotOf } = tabs;
  const repositories = (shown?.repositories ?? []).map(({ id }) => ({
    id,
    files: listings.openFolders(id),
    libraries: libraries.openFolders(id),
  }));

  function restoreAll(id: string, before: Restored): void {
    restore(id, before);
    const trees = Object.entries(before.sidebar.repositories);
    for (const [repository, saved] of trees) {
      listings.restore(repository, saved.files);
      libraries.restore(repository, saved.libraries);
    }
    sidebar.restore(id, before.sidebar);
    if (before.sourceHasFocus) sourceFocus.restore(id);
  }

  const viewState = useViewState(
    host,
    shown?.id,
    {
      tabs: tabs.tabs,
      history,
      spotOf,
      sidebar: {
        shown: sidebar.shown,
        scrollTop: sidebar.place.top,
        repositories,
      },
      sourceHasFocus: sourceFocus.isThere,
    },
    {
      restore: (id, before) => flushSync(() => restoreAll(id, before)),
      keepFiles,
    },
  );
  return {
    ...tabs,
    viewState,
    setSpot(spot: Spot): void {
      tabs.setSpot(spot);
      viewState.changed();
    },
  };
}

function useTabs(host: Host, shown: Workspace | undefined) {
  const { tabsIn, setTabsIn, show, ...held } = useTabsOfAll(host);
  const workspace = shown?.id ?? "";
  const added = shown?.repositories.map(({ id }) => id) ?? [];
  const isAdded = ({ repository }: OpenFile) => added.includes(repository);
  const tabs = keepTabs(tabsIn(workspace), isAdded);
  const selected = tabs.tabs.find(({ id }) => id === tabs.selected);
  const setTabs = (next: TabsState) => setTabsIn(workspace, next);

  const showWaiting = useEffectEvent(show);
  useEffect(() => {
    if (selected?.waits) showWaiting(selected);
  }, [selected]);

  const { dropPlaces, leaveFor, restore, turnTo, ...visits } = useVisits({
    workspace,
    isAdded,
    here: () => selected && held.spotOf(selected),
    open(spot) {
      setTabs(openTemporary(tabs, spot.place));
      held.setSpot(spot);
    },
  });

  function choose(next: TabsState, file?: OpenFile): void {
    leaveFor(file && held.spotOf(file));
    setTabs(next);
  }

  // The next press goes by the tabs and the history that are drawn. So what
  // changes them without a press is drawn at once, or the press would undo it.
  return {
    ...held,
    ...visits,
    tabs,
    selected,
    openTemporary: (file: OpenFile) => choose(openTemporary(tabs, file), file),
    openLasting: (file: OpenFile) => choose(openLasting(tabs, file), file),
    /** Shows the page of a file in place of its source, or the other way. */
    switchView(file: OpenFile): void {
      const spot = held.spotOf(file);
      turnTo({ ...spot, view: spot.view === "page" ? "source" : "page" });
    },
    close: ({ id }: { id: string }) => choose(closeTab(tabs, id)),
    restore(id: string, before: Restored): void {
      held.restore(id, before);
      restore(id, before);
    },
    /** Closes the others in every workspace, and forgets their places. */
    keepFiles(isKept: (file: OpenFile) => boolean): void {
      flushSync(() => {
        dropPlaces(isKept);
        held.keepFiles(isKept);
      });
    },
  };
}

/** The tabs of every workspace, whose files are read once they are shown. */
function useTabsOfAll(host: Host) {
  const [tabsOf, setTabsOf] = useState<ReadonlyMap<string, TabsState>>(
    new Map(),
  );
  const { keepOnly, setSpotIfNone, ...held } = useContents(host);
  const readTabs = [...tabsOf.values()]
    .flatMap(({ tabs }) => tabs)
    .filter(isRead);

  return {
    ...held,
    tabsIn: (workspace: string) => tabsOf.get(workspace) ?? noTabs,
    setTabsIn(workspace: string, next: TabsState): void {
      const after = new Map(tabsOf).set(workspace, next);
      setTabsOf(after);
      const open = [...after.values()].flatMap(({ tabs }) => tabs);
      keepOnly(new Set(open.map(({ id }) => id)));
      const known = new Set(readTabs.map(({ id }) => id));
      next.tabs
        .filter((tab) => isRead(tab) && !known.has(tab.id))
        .forEach(held.read);
    },
    /** A tab that waited to be shown. */
    show(tab: Tab): void {
      setTabsOf((all) => withRead(all, tab.id));
      held.read(tab);
    },
    restore(workspace: string, before: Restored): void {
      before.spots.forEach(setSpotIfNone);
      setTabsOf((all) => {
        const now = all.get(workspace) ?? noTabs;
        return new Map(all).set(workspace, joinedTabs(before.tabs, now));
      });
    },
    keepFiles: (isKept: (file: OpenFile) => boolean) =>
      setTabsOf(
        (all) =>
          new Map([...all].map(([id, each]) => [id, keepTabs(each, isKept)])),
      ),
    readChanged: (change: Payload<"files.changed">) =>
      readTabs.filter((tab) => isChanged(tab, change)).forEach(held.read),
  };
}

const isRead = ({ waits }: Tab) => !waits;

/** With the tab no longer waiting to be shown. */
function withRead(
  tabsOf: ReadonlyMap<string, TabsState>,
  id: string,
): ReadonlyMap<string, TabsState> {
  const read = ({ waits, ...tab }: Tab): Tab =>
    tab.id === id || !waits ? tab : { ...tab, waits };
  return new Map(
    [...tabsOf].map(([workspace, state]) => [
      workspace,
      { ...state, tabs: state.tabs.map(read) },
    ]),
  );
}

/** What each open tab holds and where its view was left, by tab id. */
function useContents(host: Host) {
  const contents = useAnswers<FileContent>(sameContent);
  const [spots] = useState(() => new Map<string, Spot>());

  return {
    contents: contents.answers,
    spotOf: (file: OpenFile): Spot => spots.get(tabId(file)) ?? startOf(file),
    setSpot(spot: Spot): void {
      spots.set(tabId(spot.place), spot);
    },
    setSpotIfNone(spot: Spot): void {
      const id = tabId(spot.place);
      if (!spots.has(id)) spots.set(id, spot);
    },
    read({ repository, path }: OpenFile): void {
      contents.ask(tabId({ repository, path }), () =>
        host.request("files.read", { repository, path }),
      );
    },
    keepOnly(ids: ReadonlySet<string>): void {
      contents.keepOnly((id) => ids.has(id));
      for (const id of spots.keys()) if (!ids.has(id)) spots.delete(id);
    },
    forgetContents(repository: string): void {
      contents.keepOnly(
        (id) => !id.startsWith(tabId({ repository, path: "" })),
      );
    },
  };
}

function startOf({ repository, path }: OpenFile): Spot {
  return {
    place: { repository, path, line: 0, column: 0 },
    view: isMarkdown(path) ? "page" : "source",
    topLine: 0,
  };
}

/** Its path starts at the folder that the repository has. */
const isLibraryFileOf = (repository: string, file: OpenFile) =>
  file.repository === repository && isLibraryFile(file);

function isChanged(
  tab: OpenFile,
  { repository, paths }: Payload<"files.changed">,
): boolean {
  return (
    tab.repository === repository &&
    paths.some((changed) =>
      isLibraryFile(tab) ? changesLibraries(changed) : holds(changed, tab.path),
    )
  );
}

/** Whether a changed path is the file, a folder around it or everything. */
function holds(changed: string, path: string): boolean {
  return changed === "" || changed === path || path.startsWith(`${changed}/`);
}

function sameList(one: string[], other: string[]): boolean {
  return (
    one.length === other.length &&
    one.every((path, index) => path === other[index])
  );
}

function sameLibraries(one: Libraries, other: Libraries): boolean {
  return JSON.stringify(one) === JSON.stringify(other);
}

function sameContent(one: FileContent, other: FileContent): boolean {
  const others = new Map<string, unknown>(Object.entries(other));
  return Object.entries(one).every(
    ([name, value]) => others.get(name) === value,
  );
}
