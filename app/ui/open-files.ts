import { useEffect, useEffectEvent, useState } from "react";
import type {
  FileContent,
  Host,
  Payload,
  Workspace,
} from "../host/contract.ts";
import { useAnswers } from "./answers.ts";
import type { Spot } from "./source.tsx";
import {
  closeTab,
  noTabs,
  type OpenFile,
  openLasting,
  openTemporary,
  type TabsState,
  tabId,
  tabsIn,
} from "./state/tabs.ts";
import { type Row, toggled } from "./state/tree.ts";

type FolderRow = Pick<Row, "path" | "name" | "open">;

const nothingOpen: ReadonlySet<string> = new Set();

export type OpenFiles = ReturnType<typeof useOpenFiles>;

/** The files in the sidebar and in tabs, kept as they are on disk. */
export function useOpenFiles(host: Host, shown: Workspace | undefined) {
  const { list, listChanged, stopFollowing, forgetFolders, ...folders } =
    useFolders(host);
  const { readChanged, forgetContents, ...tabs } = useTabs(host, shown);

  const onChanged = useEffectEvent((change: Payload<"files.changed">) => {
    listChanged(change.repository);
    readChanged(change);
  });
  const onUnwatched = useEffectEvent(stopFollowing);
  useEffect(() => {
    const stops = [
      host.on("files.changed", (change) => onChanged(change)),
      host.on("files.unwatched", (end) => onUnwatched(end)),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [host]);

  function listAndRead(repository: string): void {
    list(repository);
    readChanged({ repository, paths: [""] });
  }

  return {
    ...folders,
    ...tabs,
    /** The repository is its own folder `""`. */
    toggleRepository(repository: string): void {
      const open = folders.openFolders(repository).has("");
      folders.toggleFolder(repository, { path: "", name: "", open });
      if (!open) listAndRead(repository);
    },
    refresh(repository: string): void {
      if (folders.listings.has(repository)) listAndRead(repository);
    },
    /** For a repository that was unlinked. */
    forget(repository: string): void {
      forgetFolders(repository);
      forgetContents(repository);
    },
  };
}

function useFolders(host: Host) {
  const [foldersOf, setFoldersOf] = useState<
    ReadonlyMap<string, ReadonlySet<string>>
  >(new Map());
  const listings = useAnswers<string[]>(sameList);

  function list(repository: string): void {
    listings.ask(repository, () => host.request("files.list", { repository }));
  }

  function openFolders(repository: string): ReadonlySet<string> {
    return foldersOf.get(repository) ?? nothingOpen;
  }

  function toggleFolder(repository: string, folder: FolderRow): void {
    const open = toggled(openFolders(repository), folder);
    setFoldersOf(new Map(foldersOf).set(repository, open));
  }

  return {
    listings: listings.answers,
    openFolders,
    toggleFolder,
    list,
    listChanged(repository: string): void {
      if (openFolders(repository).has("")) list(repository);
    },
    forgetFolders(repository: string): void {
      listings.keepOnly((id) => id !== repository);
      setFoldersOf(
        (held) => new Map([...held].filter(([id]) => id !== repository)),
      );
    },
    /** Waits for a list on its way, whose answer would hide the error. */
    stopFollowing({ repository, error }: Payload<"files.unwatched">): void {
      listings.ask(repository, async () => ({ ok: false, error }));
    },
  };
}

function useTabs(host: Host, shown: Workspace | undefined) {
  const [tabsOf, setTabsOf] = useState<ReadonlyMap<string, TabsState>>(
    new Map(),
  );
  const contents = useAnswers<FileContent>(sameContent);
  const [spots] = useState(() => new Map<string, Spot>());
  const workspace = shown?.id ?? "";
  const linked = shown?.repositories.map(({ id }) => id) ?? [];
  const tabs = tabsIn(tabsOf.get(workspace) ?? noTabs, linked);
  const everyTab = [...tabsOf.values()].flatMap((each) => each.tabs);

  function read({ repository, path }: OpenFile): void {
    contents.ask(tabId({ repository, path }), () =>
      host.request("files.read", { repository, path }),
    );
  }

  function setTabs(next: TabsState): void {
    const after = new Map(tabsOf).set(workspace, next);
    setTabsOf(after);
    const open = [...after.values()].flatMap((each) => each.tabs);
    const ids = new Set(open.map(({ id }) => id));
    contents.keepOnly((id) => ids.has(id));
    for (const id of spots.keys()) if (!ids.has(id)) spots.delete(id);
    const wereOpen = new Set(everyTab.map(({ id }) => id));
    next.tabs.filter(({ id }) => !wereOpen.has(id)).forEach(read);
  }

  return {
    tabs,
    contents: contents.answers,
    /** Where each tab's view was left, by tab id. */
    spots,
    read,
    openTemporary: (file: OpenFile) => setTabs(openTemporary(tabs, file)),
    openLasting: (file: OpenFile) => setTabs(openLasting(tabs, file)),
    close: ({ id }: { id: string }) => setTabs(closeTab(tabs, id)),
    forgetContents(repository: string): void {
      contents.keepOnly(
        (id) => !id.startsWith(tabId({ repository, path: "" })),
      );
    },
    readChanged({ repository, paths }: Payload<"files.changed">): void {
      everyTab
        .filter(
          (tab) =>
            tab.repository === repository &&
            paths.some((changed) => holds(changed, tab.path)),
        )
        .forEach(read);
    },
  };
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

function sameContent(one: FileContent, other: FileContent): boolean {
  const others = new Map<string, unknown>(Object.entries(other));
  return Object.entries(one).every(
    ([name, value]) => others.get(name) === value,
  );
}
