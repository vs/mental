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
import { Failure } from "./failure.ts";
import { readSource } from "./files/read.ts";
import { LIST_LIMIT_MS, listFiles } from "./files/tree.ts";
import { watchRepository } from "./files/watch.ts";
import { librariesOf, libraryFile } from "./libraries/index.ts";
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
 * the latter. `showFirst` opens the window the app starts with. The limit on a
 * request for files is longer than a list's own, which says more.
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

  const workspaces = workspaceParts(store, windows, followed);
  const handlers: Handlers = {
    ...workspaces.handlers,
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
  };
  return {
    handlers,
    showFirst: workspaces.showFirst,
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

function workspaceParts(
  store: WorkspaceStore,
  windows: Windows,
  followed: Followed,
): {
  handlers: Pick<Handlers, WorkspaceRequest>;
  showFirst(): Promise<void>;
} {
  let open: string | null = null;
  const { changed, changedBy } = changeTeller(windows, followed);

  async function switchTo(workspace: string): Promise<void> {
    await store.open(workspace);
    open = workspace;
    changed();
  }

  const handlers: Pick<Handlers, WorkspaceRequest> = {
    "workspace.list": () => store.list(),
    "workspace.create": ({ name }) => changedBy(store.create(name)),
    "workspace.rename": ({ workspace, name }) =>
      changedBy(store.rename(workspace, name)),
    "workspace.remove": async ({ workspace }) => {
      changed({ unlinked: await store.remove(workspace) });
      if (workspace !== open) return;
      await windows.show("manage");
      windows.close("main");
    },
    "workspace.open": async ({ workspace }) => {
      await switchTo(workspace);
      await windows.show("main");
      windows.close("manage");
    },
    "workspace.switch": ({ workspace }) => switchTo(workspace),
    "workspace.manage": ({ repository }) => windows.show("manage", repository),
    "workspace.link": async ({ workspace }) => {
      const folder = await windows.pickFolder();
      return folder === null ? null : changedBy(store.link(workspace, folder));
    },
    "workspace.unlink": async ({ repository }) => {
      await store.unlink(repository);
      changed({ unlinked: [repository] });
    },
    "workspace.locate": async ({ repository }) => {
      const folder = await windows.pickFolder();
      if (folder === null) return null;
      const located = await store.locate(repository, folder);
      changed({ located: [repository] });
      return located;
    },
    "workspace.trust": ({ repository }) => changedBy(store.trust(repository)),
  };

  async function showFirst(): Promise<void> {
    open = await store.last();
    await windows.show(open === null ? "manage" : "main");
  }

  return { handlers, showFirst };
}

async function read(
  repository: Repository,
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

const librariesAreSlow = (limit: string) =>
  `Listing the libraries took longer than ${limit}, so the app ended it. Try again; if it happens again, connect or eject any network volume that holds them, or restart the app.`;

/**
 * The system can wait without end for a network volume whose server is gone.
 * The signal tells the work that nobody waits for it any longer.
 */
async function answerWithin<T>(
  limitMs: number,
  isSlow: (limit: string) => string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const limit = Promise.withResolvers<never>();
  const request = new AbortController();
  const timer = setTimeout(() => {
    const message = isSlow(`${limitMs / 1000} s`);
    limit.reject(new Failure({ category: "unavailable", message }));
  }, limitMs);
  try {
    return await Promise.race([work(request.signal), limit.promise]);
  } finally {
    clearTimeout(timer);
    request.abort();
  }
}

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
