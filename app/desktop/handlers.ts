import { join } from "node:path";
import type {
  EventName,
  FileContent,
  Handlers,
  HostError,
  Links,
  MenuCommand,
  OpenFile,
  PageName,
  Payload,
  Repository,
  RequestName,
  Result,
} from "../host/contract.ts";
import { shownName } from "../host/raw-name.ts";
import { addLibrary } from "./add-library.ts";
import { Builds } from "./builds/build.ts";
import { ModelMarks } from "./builds/marks.ts";
import { BuildRecords } from "./builds/record.ts";
import { isRefused } from "./disk-names.ts";
import { asFailure, Failure } from "./failure.ts";
import { follow } from "./files/follow.ts";
import { readImage } from "./files/image.ts";
import { readSource } from "./files/read.ts";
import { LIST_LIMIT_MS, listFiles } from "./files/tree.ts";
import { goneFiles } from "./gone-files.ts";
import { librariesOf } from "./libraries/index.ts";
import { answerWithin, diskIsSlow } from "./limit.ts";
import type { Navigation } from "./navigation/asked.ts";
import { declarationsAt } from "./navigation/declaration.ts";
import { FileNames } from "./navigation/file-names.ts";
import { signatureAt } from "./navigation/hover.ts";
import { NameSearches } from "./navigation/name-searches.ts";
import { UsageSearches } from "./navigation/usage-searches.ts";
import { endProgramsOf, userPath } from "./programs.ts";
import { readableFile } from "./readable.ts";
import { linksOf } from "./repository-links.ts";
import { launchRustAnalyzer, launchTy } from "./servers/launch.ts";
import { ServerPool } from "./servers/pool.ts";
import { Settings } from "./settings.ts";
import { toolPath } from "./tools.ts";
import type { WorkspaceRepository } from "./trust.ts";
import { ViewStates } from "./view-states.ts";
import type { WorkspaceStore } from "./workspaces.ts";

/** The app's windows, one for each of its pages. */
export interface Windows {
  /** Asks the user for a folder and gives `null` on cancel. */
  pickFolder(): Promise<string | null>;
  /** Asks for a program in the main window, as `pickFolder` does. */
  pickProgram(): Promise<string | null>;
  /** Opens an address that `webAddress` gave. */
  openInBrowser(address: string): Promise<void>;
  onMainClosed(listener: () => void): void;
  send<E extends EventName>(event: E, payload: Payload<E>): void;
  /** Opens the page's window or brings it to the front, at an added folder. */
  show(page: PageName, repository?: string): Promise<void>;
  isOpen(page: PageName): boolean;
  close(page: PageName): void;
  /** What the application menu offers while the page's window is in front. */
  setCommands(page: PageName, commands: MenuCommand[]): void;
  /** What keeps the windows from being as they were left, for a page to show. */
  problems(): HostError[];
}

/** With 24 apps starting at once, the first window was there within 2 s. */
const START_LIMIT_MS = 30_000;

const VERSION_LIMIT_MS = 10_000;

/** How long a list waits for a watch, whose late start has it read again. */
const WATCH_WAIT_MS = 1_000;

const browserIsSlow = (limit: string) =>
  `The system didn't answer within ${limit} whether your browser opened. Look at the browser, then click the link again.`;

type WorkspaceRequest = Extract<RequestName, `workspace.${string}`>;
type BuildRequest = Extract<RequestName, `build.${string}` | `model.${string}`>;
type ServerRequest = Extract<RequestName, `servers.${string}`>;

/** What a test sets to its own. */
interface Settable {
  limitMs?: number | undefined;
  startLimitMs?: number | undefined;
  betweenReadsMs?: number | undefined;
  /** The path of the program. */
  mentalc?: string;
}

/**
 * Answers every request, and tells the pages what changes: in the workspaces,
 * in a repository from the first time its files are listed or one is read, and
 * in those of the workspace whose links were asked for last. `stop` ends the
 * latter two, the language servers and the builds, and settles once those
 * programs have ended. `showFirst` opens the window the app starts with. The
 * limit on each request is longer than a list's own, which says more.
 */
export function desktopHandlers(
  store: WorkspaceStore,
  windows: Windows,
  {
    limitMs = LIST_LIMIT_MS + 5_000,
    startLimitMs = START_LIMIT_MS,
    mentalc = toolPath("mentalc"),
    betweenReadsMs,
  }: Settable = {},
): {
  handlers: Handlers;
  showFirst(): Promise<void>;
  stop(): Promise<void>;
} {
  const settings = new Settings(store.dataFolder);
  const caches = join(store.dataFolder, "cache");
  const servers = serversFor(windows, settings, caches);
  const fileNames = new FileNames((repository) =>
    followed.isAtWork(repository),
  );
  const { builds, marks } = buildsFor(store, windows, mentalc, {
    limitMs,
    betweenReadsMs,
  });
  const followed = new Followed({ windows, servers, fileNames, marks });
  const navigation = { store, servers, caches, diskMs: limitMs };
  const searches = searchesFor(windows, navigation, fileNames);
  windows.onMainClosed(searches.stop);
  const states = new ViewStates(store, () =>
    windows.send("workspace.changed", { dropped: [], located: [] }),
  );
  windows.onMainClosed(() => states.flush());

  const handlers: Handlers = {
    ...workspaceHandlers(
      store,
      windows,
      { followed, servers, searches, builds, states },
      limitMs,
    ),
    ...serverHandlers(store, windows, { servers, settings }, limitMs),
    ...buildHandlers(store, { builds, marks }, limitMs),
    ...fileHandlers(store, followed, caches, limitMs),
    ...nameHandlers(navigation, searches),
    "view.read": ({ workspace }) => states.read(workspace),
    "view.save": ({ workspace, state }) => states.save(workspace, state),
    "links.list": ({ workspace }) =>
      answerWithin(limitMs, diskIsSlow, () =>
        followedLinks(store, followed, workspace),
      ),
    "web.open": ({ address }) =>
      answerWithin(limitMs, browserIsSlow, () =>
        windows.openInBrowser(address),
      ),
    "menu.show": async ({ page, commands }) =>
      windows.setCommands(page, commands),
  };
  return {
    handlers,
    showFirst: () => openFirst(store, windows, startLimitMs),
    stop: async () => {
      searches.stop();
      followed.stopAll();
      marks.stop();
      await Promise.all([servers.stopAll(), builds.stopAll()]);
    },
  };
}

function fileHandlers(
  store: WorkspaceStore,
  followed: Followed,
  caches: string,
  limitMs: number,
): Pick<
  Handlers,
  "files.gone" | "files.image" | "files.list" | "files.read" | "libraries.list"
> {
  const repositoryWith = (repository: string) =>
    store.withRepository(repository, (each) => each);

  const opened = (repository: string) =>
    store.withRepository(repository, (found) => ({
      found,
      watch: followed.open(found),
    }));

  async function list(repository: string): Promise<string[]> {
    const { found, watch } = await opened(repository);
    await watch.awaited;
    return listFiles(found);
  }

  /** The list and the links say why a folder can't be followed. */
  async function read({ repository, path }: OpenFile): Promise<FileContent> {
    const { found, watch } = await opened(repository);
    await watch.awaited.catch(() => undefined);
    return readFileOf(found, path, caches);
  }

  return {
    "files.list": ({ repository }) =>
      answerWithin(limitMs, diskIsSlow, () => list(repository)),
    "files.read": (file) => answerWithin(limitMs, diskIsSlow, () => read(file)),
    "files.image": ({ repository, path }) =>
      answerWithin(limitMs, diskIsSlow, async () =>
        readImage(
          await readableFile(await repositoryWith(repository), path, caches),
        ),
      ),
    "files.gone": ({ files }) =>
      goneFiles(files, repositoryWith, caches, limitMs),
    "libraries.list": ({ repository }) =>
      answerWithin(limitMs, librariesAreSlow, async (signal) =>
        librariesOf(await repositoryWith(repository), signal),
      ),
  };
}

async function readFileOf(
  repository: WorkspaceRepository,
  path: string,
  caches: string,
): Promise<FileContent> {
  const content = await readSource(
    await readableFile(repository, path, caches),
  );
  if (content.kind !== "deleted" || !(await isRefused(repository.path, path))) {
    return content;
  }
  throw new Failure({
    category: "unavailable",
    message: `${shownName(path)} isn't on the disk, which can't hold a name that isn't UTF-8. To read it here, rename it in Git on a system that can hold it, such as Linux.`,
  });
}

/** The searches that go on for the open workspace, which `stop` ends. */
type Searches = ReturnType<typeof searchesFor>;

function searchesFor(
  windows: Windows,
  navigation: Navigation,
  fileNames: FileNames,
) {
  const tell = <E extends EventName>(event: E, payload: Payload<E>) =>
    windows.send(event, payload);
  const usages = new UsageSearches(navigation, tell);
  const names = new NameSearches(navigation, fileNames, tell);
  const stop = () => {
    usages.stop();
    names.stop();
  };
  return { usages, names, stop };
}

/** For what is asked about a name in the source, or by a part of one. */
function nameHandlers(
  navigation: Navigation,
  { usages, names }: Searches,
): Pick<
  Handlers,
  | "navigation.declaration"
  | "navigation.hover"
  | "usages.find"
  | "usages.cancel"
  | "names.search"
  | "names.cancel"
> {
  return {
    "navigation.declaration": (place) => declarationsAt(navigation, place),
    "navigation.hover": (place) => signatureAt(navigation, place),
    "usages.find": (asked) => usages.find(asked),
    "usages.cancel": async ({ search }) => usages.cancel(search),
    "names.search": (asked) => names.search(asked),
    "names.cancel": async ({ search }) => names.cancel(search),
  };
}

/** Follows what is there before it is read, or a change could be missed. */
async function followedLinks(
  store: WorkspaceStore,
  followed: Followed,
  workspace: string,
): Promise<Links> {
  followed.showLinksOf(workspace);
  const repositories = await store.repositoriesOf(workspace);
  const unfollowed = await Promise.all(
    repositories
      .filter(({ state }) => state === "present")
      .map((repository) =>
        problemOf(repository, async () => {
          const watch = await store.withRepository(repository.id, (found) =>
            followed.followForLinks(workspace, found),
          );
          await watch?.awaited;
        }),
      ),
  );
  const { found, problems } = await linksOf(repositories);
  return { found, problems: [...unfollowed.flat(), ...problems] };
}

/**
 * Each page shows the problems it is given with the workspaces. None of a saved
 * file is "unavailable": the page would offer to try again, which is no help.
 */
async function listed(
  store: WorkspaceStore,
  windows: Windows,
  states: ViewStates,
): Promise<Result<"workspace.list">> {
  const { problems, ...workspaces } = await store.list();
  return {
    ...workspaces,
    problems: [
      ...problems,
      ...[...windows.problems(), ...states.problems()].map(({ message }) => ({
        category: "validation" as const,
        message,
      })),
    ],
  };
}

/** A start that was given up opens no window later. */
function openFirst(
  store: WorkspaceStore,
  windows: Windows,
  limitMs: number,
): Promise<void> {
  return answerWithin(limitMs, startIsSlow, async (signal) => {
    const page = (await store.openLast()) ? "main" : "manage";
    if (!signal.aborted) await windows.show(page);
  });
}

/** Only the main window keeps servers, so none is kept without it. */
function serversFor(
  windows: Windows,
  settings: Settings,
  caches: string,
): ServerPool {
  const servers = new ServerPool(
    {
      python: (repository, signal) =>
        launchTy(toolPath("ty"), caches, repository, signal),
      rust: async (repository, signal) =>
        launchRustAnalyzer(
          await settings.rustAnalyzer(),
          repository,
          VERSION_LIMIT_MS,
          signal,
        ),
    },
    (statuses) => windows.send("servers.changed", statuses),
  );
  windows.onMainClosed(() => servers.keep([]));
  return servers;
}

/** The builds, and what they and other changes leave of the models. */
function buildsFor(
  store: WorkspaceStore,
  windows: Windows,
  mentalc: string,
  times: Pick<Settable, "betweenReadsMs"> & { limitMs: number },
): Building {
  const records = new BuildRecords(store.dataFolder);
  const builds = new Builds(mentalc, records, (build) => {
    windows.send("build.changed", build);
    if (build.end) marks.read(build.path);
  });
  const marks = new ModelMarks({
    records,
    isBuilding: (path) => builds.isBuilding(path),
    tell: (model) => windows.send("model.changed", model),
    ...times,
  });
  return { builds, marks };
}

interface Building {
  builds: Builds;
  marks: ModelMarks;
}

/** What goes on for a repository until it is removed or located. */
interface Running {
  followed: Followed;
  servers: ServerPool;
  searches: Searches;
  builds: Builds;
  states: ViewStates;
}

/**
 * Tells every window of a change. A folder that is gone is followed no more, and
 * what runs there ends.
 */
function changeTeller(
  windows: Windows,
  { followed, servers, searches, builds }: Omit<Running, "states">,
) {
  function changed({
    dropped = [],
    located = [],
  }: {
    dropped?: string[];
    located?: Pick<Repository, "id" | "path">[];
  } = {}): void {
    const moved = located.map(({ id }) => id);
    const gone = [...dropped, ...moved];
    if (gone.length > 0) searches.stop();
    for (const repository of gone) {
      followed.stop(repository);
      servers.forget(repository);
      endProgramsOf(repository);
    }
    for (const repository of dropped) builds.forget(repository);
    for (const { id, path } of located) builds.forget(id, path);
    windows.send("workspace.changed", { dropped, located: moved });
  }

  async function changedBy<T>(change: Promise<T>): Promise<T> {
    const result = await change;
    changed();
    return result;
  }

  /** What is searched for belongs to the workspace that was open. */
  function opening(change: Promise<void>): Promise<void> {
    searches.stop();
    return changedBy(change);
  }

  return { changed, changedBy, opening };
}

/** A change that took too long can still be made, and is told then. */
function workspaceHandlers(
  store: WorkspaceStore,
  windows: Windows,
  running: Running,
  limitMs: number,
): Pick<Handlers, WorkspaceRequest> {
  const { changed, changedBy, opening } = changeTeller(windows, running);
  const change = <T>(work: (signal: AbortSignal) => Promise<T>) =>
    answerWithin(limitMs, changeIsSlow, work);

  /** The time the user takes to pick a folder doesn't count. */
  async function changeToPicked<T>(work: (folder: string) => Promise<T>) {
    const folder = await windows.pickFolder();
    return folder === null ? null : change(() => work(folder));
  }

  return {
    "workspace.list": () =>
      answerWithin(limitMs, diskIsSlow, () =>
        listed(store, windows, running.states),
      ),
    "workspace.create": ({ name }) =>
      change(() => changedBy(store.create(name))),
    "workspace.rename": ({ workspace, name }) =>
      change(() => changedBy(store.rename(workspace, name))),
    "workspace.remove": ({ workspace }) =>
      change(async () => {
        changed({ dropped: await store.remove(workspace) });
        if (store.isOpen(workspace)) await replaceMain(windows);
        await running.states.forget(workspace);
      }),
    "workspace.open": ({ workspace }) =>
      change(async (signal) => {
        await opening(store.open(workspace));
        await replaceManage(windows, signal);
      }),
    "workspace.switch": ({ workspace }) =>
      change(() => opening(store.open(workspace))),
    "workspace.manage": ({ repository }) =>
      answerWithin(limitMs, manageIsSlow, () =>
        windows.show("manage", repository),
      ),
    "workspace.add": ({ workspace }) =>
      changeToPicked((folder) => changedBy(store.add(workspace, folder))),
    "workspace.drop": ({ repository }) =>
      change(async () => {
        await store.drop(repository);
        changed({ dropped: [repository] });
      }),
    "workspace.locate": ({ repository }) =>
      changeToPicked((folder) =>
        store.locate(repository, folder, async (path, before) => {
          changed({ located: [{ id: repository, path }] });
          await running.builds.carryRecord(repository, before, path);
        }),
      ),
    "workspace.addLibrary": (asked) =>
      change((signal) => changedBy(addLibrary(store, asked, signal))),
    "workspace.trust": ({ repository, path }) =>
      change(() => changedBy(store.trust(repository, path))),
  };
}

async function replaceMain(windows: Windows): Promise<void> {
  await windows.show("manage");
  windows.close("main");
}

/** Shows the main window, and closes Manage Workspaces once it is there. */
async function replaceManage(
  windows: Windows,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return;
  await windows.show("main");
  const hasReplaced = !signal.aborted && windows.isOpen("main");
  if (hasReplaced) windows.close("manage");
}

/** A server starts between two changes, so that a removal ends it. */
function serverHandlers(
  store: WorkspaceStore,
  windows: Windows,
  { servers, settings }: { servers: ServerPool; settings: Settings },
  limitMs: number,
): Pick<Handlers, ServerRequest> {
  return {
    "servers.keep": async ({ servers: kept }) => {
      servers.keep(kept);
      await answerWithin(limitMs, diskIsSlow, () =>
        Promise.all(
          kept.map(({ repository, language }) =>
            store.withRepository(repository, (found) =>
              servers.startKept(found, language),
            ),
          ),
        ),
      );
    },
    "servers.restart": async ({ repository, language }) => {
      const { restarted } = await answerWithin(limitMs, diskIsSlow, () =>
        store.withRepository(repository, (found) => ({
          restarted: servers.restart(found, language),
        })),
      );
      await restarted;
    },
    "servers.pick": async () => {
      const program = await windows.pickProgram();
      if (program === null) return;
      await answerWithin(limitMs, changeIsSlow, () =>
        settings.setRustAnalyzer(program),
      );
      servers.restartFailed("rust");
    },
  };
}

/** A build starts between two changes, so that a removal ends it. */
function buildHandlers(
  store: WorkspaceStore,
  { builds, marks }: Building,
  limitMs: number,
): Pick<Handlers, BuildRequest> {
  return {
    "build.start": ({ repository }) =>
      answerWithin(limitMs, diskIsSlow, async (signal) => {
        const programs = await userPath();
        await store.withRepository(repository, (found) => {
          signal.throwIfAborted();
          builds.start(found, programs);
        });
      }),
    "build.cancel": (build) => builds.cancel(build),
    "build.list": async () => builds.list(),
    "model.read": ({ workspace }) =>
      answerWithin(limitMs, diskIsSlow, async () => {
        for (const each of await store.repositoriesOf(workspace)) {
          const hasModel = each.languages.includes("python");
          if (hasModel && each.state === "present") marks.read(each.path);
        }
      }),
  };
}

const startIsSlow = (limit: string) =>
  `The first window didn't open within ${limit}. The disk that holds the app or its data folder may not answer: connect it again or eject it, then start the app again.`;

const changeIsSlow = (limit: string) =>
  `The change took longer than ${limit}. It can still be made once the disk answers, and is shown then. Connect a network volume or a disk that doesn't answer again, or eject it, then try again.`;

const manageIsSlow = (limit: string) =>
  `Opening Manage Workspaces took longer than ${limit}. Try again; if it happens again, restart the app.`;

const librariesAreSlow = (limit: string) =>
  `Listing the libraries took longer than ${limit}, so the app ended it. Try again; if it happens again, connect or eject any network volume that holds them, or restart the app.`;

async function problemOf(
  { id, name }: Repository,
  follow: () => Promise<void>,
): Promise<Links["problems"]> {
  try {
    await follow();
    return [];
  } catch (error) {
    const { message, command } = asFailure(error);
    const text = `Some links of ${name} can be out of date: ${message}`;
    return [{ repository: id, message: text, command }];
  }
}

/** What hears of a change in a repository. */
interface Hearing {
  windows: Windows;
  servers: ServerPool;
  fileNames: FileNames;
  marks: ModelMarks;
}

interface Watch {
  stop(): void;
  isAtWork: boolean;
  /** Settles once a list can be read, and rejects if the watch can't start. */
  awaited: Promise<void>;
}

/**
 * Follows an opened repository until it is removed or located, and any other
 * until the links of another workspace are asked for.
 */
class Followed {
  readonly #hearing: Hearing;
  readonly #watches = new Map<string, Watch>();
  readonly #opened = new Set<string>();
  /** Why the system ended a watch that no search for links starts again. */
  readonly #failed = new Map<string, Failure>();
  #linksOf: string | undefined;

  constructor(hearing: Hearing) {
    this.#hearing = hearing;
  }

  isAtWork(repository: string): boolean {
    return this.#watches.get(repository)?.isAtWork ?? false;
  }

  open(repository: Repository): Watch {
    this.#failed.delete(repository.id);
    this.#opened.add(repository.id);
    return this.#follow(repository);
  }

  showLinksOf(workspace: string): void {
    if (workspace === this.#linksOf) return;
    this.#linksOf = workspace;
    this.#failed.clear();
    for (const repository of this.#watches.keys()) {
      if (!this.#opened.has(repository)) this.stop(repository);
    }
  }

  /** Follows nothing for a workspace whose links came late. */
  followForLinks(workspace: string, repository: Repository): Watch | undefined {
    if (workspace !== this.#linksOf) return undefined;
    const failure = this.#failed.get(repository.id);
    if (failure) throw failure;
    return this.#follow(repository);
  }

  #follow({ id, path }: Repository): Watch {
    const known = this.#watches.get(id);
    if (known) return known;
    const { started, stop } = follow(
      path,
      (paths) => this.#tellChanged(id, path, paths),
      (failure) => this.#end(id, failure),
    );
    const over = Promise.withResolvers<void>();
    let isLate = false;
    const wait = setTimeout(() => {
      isLate = true;
      over.resolve();
    }, WATCH_WAIT_MS);
    const watch: Watch = { stop, isAtWork: false, awaited: over.promise };
    this.#watches.set(id, watch);
    started
      .then(
        () => {
          watch.isAtWork = true;
          const isFollowed = this.#watches.get(id) === watch;
          if (isLate && isFollowed) this.#tellChanged(id, path, [""]);
          over.resolve();
        },
        (failure: Failure) => {
          if (isLate) return this.#end(id, failure);
          this.stop(id);
          over.reject(failure);
        },
      )
      .finally(() => clearTimeout(wait));
    return watch;
  }

  #tellChanged(id: string, path: string, paths: string[]): void {
    const { windows, servers, fileNames, marks } = this.#hearing;
    fileNames.forget(id);
    windows.send("files.changed", { repository: id, paths });
    servers.tellChanged(path, paths);
    marks.changed(path, paths);
  }

  /** The files of one never opened aren't shown, so only its links change. */
  #end(repository: string, failure: Failure): void {
    const { category, message } = failure;
    const { windows, fileNames } = this.#hearing;
    fileNames.forget(repository);
    if (category !== "not-found") this.#failed.set(repository, failure);
    const wasOpened = this.#opened.delete(repository);
    this.#watches.delete(repository);
    if (wasOpened) {
      const error = { category, message };
      windows.send("files.unwatched", { repository, error });
    } else {
      windows.send("files.changed", { repository, paths: [""] });
    }
  }

  stop(repository: string): void {
    this.#hearing.fileNames.forget(repository);
    this.#watches.get(repository)?.stop();
    this.#watches.delete(repository);
    this.#opened.delete(repository);
    this.#failed.delete(repository);
  }

  stopAll(): void {
    for (const repository of this.#watches.keys()) this.stop(repository);
  }
}
