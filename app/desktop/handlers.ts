import { resolve } from "node:path";
import type {
  EventName,
  FileContent,
  Handlers,
  Payload,
  Repository,
} from "../host/contract.ts";
import { Access } from "./access.ts";
import { Failure } from "./failure.ts";
import { readSource } from "./files/read.ts";
import { LIST_LIMIT_MS, listFiles } from "./files/tree.ts";
import { watchRepository } from "./files/watch.ts";
import { librariesOf, libraryFile } from "./libraries/index.ts";
import { type WorkspaceStore, workspaceHandlers } from "./workspaces.ts";

type Send = <E extends EventName>(event: E, payload: Payload<E>) => void;

/**
 * Answers every request, and tells the page through `send` what changes in a
 * repository from the first time its files are listed. `stop` ends that. The
 * limit on a request for files is longer than a list's own, which says more.
 */
export function desktopHandlers(
  store: WorkspaceStore,
  pickFolder: () => Promise<string | null>,
  send: Send,
  limitMs = LIST_LIMIT_MS + 5_000,
): { handlers: Handlers; stop(): void } {
  const workspaces = workspaceHandlers(store, pickFolder);
  const followed = new Followed(send);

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
    ...workspaces,
    "workspace.unlink": async (params) => {
      await workspaces["workspace.unlink"](params);
      followed.stop(params.repository);
    },
    "workspace.locate": async (params) => {
      const located = await workspaces["workspace.locate"](params);
      if (located) followed.stop(located.id);
      return located;
    },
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
  return { handlers, stop: () => followed.stopAll() };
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
  readonly #send: Send;
  readonly #watchers = new Map<string, () => void>();

  constructor(send: Send) {
    this.#send = send;
  }

  start({ id, path }: Repository): void {
    if (this.#watchers.has(id)) return;
    const stop = watchRepository(
      path,
      (paths) => this.#send("files.changed", { repository: id, paths }),
      ({ category, message }) => {
        this.#watchers.delete(id);
        this.#send("files.unwatched", {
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
