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
  Workspace,
} from "../host/contract.ts";
import { useAnswers } from "./answers.ts";
import type { Spot } from "./state/history.ts";
import { changesLanguages, changesLibraries } from "./state/libraries.ts";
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
import { type Row, toggled } from "./state/tree.ts";
import { joinedTabs, type Restored } from "./state/view-state.ts";
import { useViewState } from "./view-state.ts";
import { useVisits } from "./visits.ts";

type FolderRow = Pick<Row, "path" | "name" | "open">;

const nothingOpen: ReadonlySet<string> = new Set();

export type OpenFiles = ReturnType<typeof useOpenFiles>;

/** The files in the sidebar and in tabs, kept as they are on disk. */
export function useOpenFiles(
  host: Host,
  shown: Workspace | undefined,
  listWorkspaces: () => void,
) {
  const { listings, libraries } = useLists(host);
  const { readChanged, forgetContents, keepFiles, ...tabs } = useSavedTabs(
    host,
    shown,
  );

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

  return {
    ...tabs,
    listings,
    libraries,
    toggleRepository(repository: string): void {
      if (!listings.isOpen(repository)) {
        listAndRead(repository);
        listWorkspaces();
      }
      listings.toggle(repository);
    },
    refresh: listAndRead,
  };
}

function useLists(host: Host) {
  const listings = useFolders(
    (repository) => host.request("files.list", { repository }),
    sameList,
  );
  const libraries = useFolders(
    (repository) => host.request("libraries.list", { repository }),
    sameLibraries,
  );
  return { listings, libraries };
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
) {
  const [foldersOf, setFoldersOf] = useState<
    ReadonlyMap<string, ReadonlySet<string>>
  >(new Map());
  const { answers, ask, keepOnly } = useAnswers<T>(same);

  /** The tree itself is its folder `""`. */
  function openFolders(repository: string): ReadonlySet<string> {
    return foldersOf.get(repository) ?? nothingOpen;
  }

  function isOpen(repository: string): boolean {
    return openFolders(repository).has("");
  }

  function toggleFolder(repository: string, folder: FolderRow): void {
    setFoldersOf((held) => {
      const open = held.get(repository) ?? nothingOpen;
      return new Map(held).set(repository, toggled(open, folder));
    });
  }

  function list(repository: string): void {
    ask(repository, () => request(repository));
  }

  function dropAnswer(repository: string): void {
    keepOnly((id) => id !== repository);
  }

  return {
    answers,
    openFolders,
    isOpen,
    toggleFolder,
    toggle(repository: string): void {
      const open = isOpen(repository);
      toggleFolder(repository, { path: "", name: "", open });
    },
    list,
    /** Asked in turn, or a list on its way would hide the error. */
    showError(repository: string, error: HostError): void {
      ask(repository, async () => ({ ok: false, error }));
    },
    listIfOpen(repository: string): void {
      if (isOpen(repository)) list(repository);
    },
    /** Also when the first answer is still on its way, or it was closed. */
    wasAsked: (repository: string) =>
      isOpen(repository) || answers.has(repository),
    dropAnswer,
    forget(repository: string): void {
      dropAnswer(repository);
      setFoldersOf(
        (held) => new Map([...held].filter(([id]) => id !== repository)),
      );
    },
  };
}

/** The tabs, as they were left at the start. */
function useSavedTabs(host: Host, shown: Workspace | undefined) {
  const { restore, history, ...tabs } = useTabs(host, shown);
  const { keepFiles, spotOf } = tabs;
  const { changed, ...viewState } = useViewState(
    host,
    shown?.id,
    { tabs: tabs.tabs, history, spotOf },
    { restore, keepFiles },
  );
  return {
    ...tabs,
    viewState,
    setSpot(spot: Spot): void {
      tabs.setSpot(spot);
      changed();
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

  const { dropPlaces, leaveFor, restore, ...visits } = useVisits({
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
    close: ({ id }: { id: string }) => choose(closeTab(tabs, id)),
    restore(id: string, before: Restored): void {
      flushSync(() => {
        held.restore(id, before);
        restore(id, before);
      });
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
  return { place: { repository, path, line: 0, column: 0 }, scrollTop: 0 };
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
