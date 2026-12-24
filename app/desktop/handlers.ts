import { resolve } from "node:path";
import type {
  EventName,
  FileContent,
  Handlers,
  Payload,
  Repository,
  RequestName,
} from "../host/contract.ts";
import { Access } from "./access.ts";
import { readSource } from "./files/read.ts";
import { LIST_LIMIT_MS, listFiles } from "./files/tree.ts";
import { watchRepository } from "./files/watch.ts";
import { librariesOf, libraryFile } from "./libraries/index.ts";
import { answerWithin } from "./limit.ts";
import { linksOf } from "./repository-links.ts";
import type { LinkedRepository } from "./trust.ts";
import type { WorkspaceStore } from "./workspaces.ts";

export type PageName = "main" | "manage";

/** The app's windows, one for each of its pages. */
export interface Windows {
  /** Asks the user for a folder and gives `null` on cancel. */
  pickFolder(): Promise<string | null>;
  send<E extends EventName>(event: E, payload: Payload<E>): void;
  /** Opens the page's window or brings it to the front, at a linked folder. */
  show(page: PageName, repository?: string): Promise<void>;
  close(page: PageName): void;
}

type WorkspaceRequest = Extract<RequestName, `workspace.${string}`>;

/**
 * Answers every request, and tells the pages what changes: in the workspaces,
 * and in a repository from the first time its files are listed. `stop` ends
 * the latter. `showFirst` opens the window the app starts with. The limit on
 * each request is longer than a list's own, which says more.
 */
export function desktopHandlers(
  store: WorkspaceStore,
  windows: Windows,
  limitMs = LIST_LIMIT_MS + 5_000,
): { handlers: Handlers; showFirst(): Promise<void>; stop(): void } {
  const followed = new Followed(windows);

  const linked = (repository: string) =>
    store.withRepository(repository, (found) => found);

  async function list(repository: string): Promise<string[]> {
    return listFiles(
      await store.withRepository(repository, (found) => {
        followed.start(found);
        return found;
      }),
    );
  }

  const handlers: Handlers = {
    ...workspaceHandlers(store, windows, followed, limitMs),
    "files.list": ({ repository }) =>
      answerWithin(limitMs, diskIsSlow, () => list(repository)),
    "files.read": ({ repository, path }) =>
      answerWithin(limitMs, diskIsSlow, async () =>
        read(await linked(repository), path),
      ),
    "libraries.list": ({ repository }) =>
      answerWithin(limitMs, librariesAreSlow, async (signal) =>
        librariesOf(await linked(repository), signal),
      ),
    "links.list": ({ workspace }) =>
      answerWithin(limitMs, diskIsSlow, async () =>
        linksOf(await store.repositoriesOf(workspace)),
      ),
  };
  return {
    handlers,
    showFirst: async () =>
      windows.show((await store.openLast()) ? "main" : "manage"),
    stop: () => followed.stopAll(),
  };
}

/** Tells every window of a change, and follows no folder that is gone. */
function changeTeller(windows: Windows, followed: Followed) {
  function changed({
    unlinked = [],
    located = [],
  }: Partial<Payload<"workspace.changed">> = {}): void {
    for (const repository of [...unlinked, ...located]) {
      followed.stop(repository);
    }
    windows.send("workspace.changed", { unlinked, located });
  }

  async function changedBy<T>(change: Promise<T>): Promise<T> {
    const result = await change;
    changed();
    return result;
  }

  return { changed, changedBy };
}

/** A change that took too long can still be made, and is told then. */
function workspaceHandlers(
  store: WorkspaceStore,
  windows: Windows,
  followed: Followed,
  limitMs: number,
): Pick<Handlers, WorkspaceRequest> {
  const { changed, changedBy } = changeTeller(windows, followed);
  const change = <T>(work: (signal: AbortSignal) => Promise<T>) =>
    answerWithin(limitMs, changeIsSlow, work);

  /** The time the user takes to pick a folder doesn't count. */
  async function changeToPicked<T>(work: (folder: string) => Promise<T>) {
    const folder = await windows.pickFolder();
    return folder === null ? null : change(() => work(folder));
  }

  return {
    "workspace.list": () =>
      answerWithin(limitMs, diskIsSlow, () => store.list()),
    "workspace.create": ({ name }) =>
      change(() => changedBy(store.create(name))),
    "workspace.rename": ({ workspace, name }) =>
      change(() => changedBy(store.rename(workspace, name))),
    "workspace.remove": ({ workspace }) =>
      change(async () => {
        changed({ unlinked: await store.remove(workspace) });
        if (!store.isOpen(workspace)) return;
        await windows.show("manage");
        windows.close("main");
      }),
    "workspace.open": ({ workspace }) =>
      change(async (signal) => {
        await changedBy(store.open(workspace));
        if (signal.aborted) return;
        await windows.show("main");
        windows.close("manage");
      }),
    "workspace.switch": ({ workspace }) =>
      change(() => changedBy(store.open(workspace))),
    "workspace.manage": ({ repository }) =>
      answerWithin(limitMs, manageIsSlow, () =>
        windows.show("manage", repository),
      ),
    "workspace.link": ({ workspace }) =>
      changeToPicked((folder) => changedBy(store.link(workspace, folder))),
    "workspace.unlink": ({ repository }) =>
      change(async () => {
        await store.unlink(repository);
        changed({ unlinked: [repository] });
      }),
    "workspace.locate": ({ repository }) =>
      changeToPicked((folder) =>
        store.locate(repository, folder, () =>
          changed({ located: [repository] }),
        ),
      ),
    "workspace.trust": ({ repository, path }) =>
      change(() => changedBy(store.trust(repository, path))),
  };
}

async function read(
  repository: LinkedRepository,
  path: string,
): Promise<FileContent> {
  const file = resolve(repository.path, path);
  const access = new Access();
  access.allow(repository.path);
  const allowed = await access.check(file).catch(async (refusal: unknown) => {
    const inLibrary = await libraryFile(repository, file);
    if (inLibrary === undefined) throw refusal;
    access.allow(inLibrary);
    return access.check(inLibrary);
  });
  return readSource(allowed);
}

const diskIsSlow = (limit: string) =>
  `Reading the disk took longer than ${limit}. A network volume or a disk may not answer: connect it again or eject it, then try again.`;

const changeIsSlow = (limit: string) =>
  `The change took longer than ${limit}. It can still be made once the disk answers, and is shown then. Connect a network volume or a disk that doesn't answer again, or eject it, then try again.`;

const manageIsSlow = (limit: string) =>
  `Opening Manage Workspaces took longer than ${limit}. Try again; if it happens again, restart the app.`;

const librariesAreSlow = (limit: string) =>
  `Listing the libraries took longer than ${limit}, so the app ended it. Try again; if it happens again, connect or eject any network volume that holds them, or restart the app.`;

class Followed {
  readonly #windows: Windows;
  readonly #watchers = new Map<string, () => void>();

  constructor(windows: Windows) {
    this.#windows = windows;
  }

  start({ id, path }: Repository): void {
    if (this.#watchers.has(id)) return;
    const stop = watchRepository(
      path,
      (paths) => this.#windows.send("files.changed", { repository: id, paths }),
      ({ category, message }) => {
        this.#watchers.delete(id);
        this.#windows.send("files.unwatched", {
          repository: id,
          error: { category, message },
        });
      },
    );
    this.#watchers.set(id, stop);
  }

  stop(repository: string): void {
    this.#watchers.get(repository)?.();
    this.#watchers.delete(repository);
  }

  stopAll(): void {
    for (const repository of this.#watchers.keys()) this.stop(repository);
  }
}
