import { resolve } from "node:path";
import type {
  EventName,
  Handlers,
  Payload,
  Repository,
} from "../host/contract.ts";
import { Access } from "./access.ts";
import { readSource } from "./files/read.ts";
import { listFiles } from "./files/tree.ts";
import { watchRepository } from "./files/watch.ts";
import { type WorkspaceStore, workspaceHandlers } from "./workspaces.ts";

type Send = <E extends EventName>(event: E, payload: Payload<E>) => void;

/**
 * Answers every request, and tells the page through `send` what changes in a
 * repository from the first time its files are listed. `stop` ends that.
 */
export function desktopHandlers(
  store: WorkspaceStore,
  pickFolder: () => Promise<string | null>,
  send: Send,
): { handlers: Handlers; stop(): void } {
  const workspaces = workspaceHandlers(store, pickFolder);
  const followed = new Followed(send);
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
    "files.list": async ({ repository }) =>
      listFiles(
        await store.withRepository(repository, (found) => {
          followed.start(found);
          return found;
        }),
      ),
    "files.read": async ({ repository, path }) => {
      const folder = await store.withRepository(
        repository,
        (found) => found.path,
      );
      const access = new Access();
      access.allow(folder);
      return readSource(await access.check(resolve(folder, path)));
    },
  };
  return { handlers, stop: () => followed.stopAll() };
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
