import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type HostError, type ViewState, viewState } from "../host/contract.ts";
import { Failure } from "./failure.ts";
import { SavedFile } from "./saved-file.ts";
import type { WorkspaceStore } from "./workspaces.ts";

interface Held {
  file: SavedFile<ViewState>;
  /** The newest state, which can be newer than the file. */
  state: ViewState | null;
  problem: HostError | null;
}

/** How each workspace was left, in a file of its own in the data folder. */
export class ViewStates {
  readonly #store: WorkspaceStore;
  readonly #tell: () => void;
  readonly #held = new Map<string, Held>();

  /** `tell` is called when `problems` can give something else than before. */
  constructor(store: WorkspaceStore, tell: () => void) {
    this.#store = store;
    this.#tell = tell;
  }

  /**
   * A damaged file is as if nothing was open. One that the disk refuses can be
   * sound, so that fails: the page asks again, and saves nothing until then.
   */
  async read(workspace: string): Promise<ViewState | null> {
    const held = await this.#store.withWorkspace(workspace, () =>
      this.#heldFor(workspace),
    );
    if (held.state !== null) return held.state;
    const reply = await held.file.read();
    if (reply.ok) return reply.value;
    if (reply.error.category === "unavailable") throw new Failure(reply.error);
    this.#note(held, reply.error);
    return null;
  }

  /** The page waits before it saves, so each state is written at once. */
  save(workspace: string, state: ViewState): Promise<void> {
    return this.#store.withWorkspace(workspace, () => {
      const held = this.#heldFor(workspace);
      held.state = state;
      held.file.save(state);
      void held.file.flush();
    });
  }

  /** Tries again to write what couldn't be written. */
  flush(): void {
    for (const { file } of this.#held.values()) void file.flush();
  }

  /** Deletes the state of a workspace that was removed. */
  async forget(workspace: string): Promise<void> {
    const held = this.#held.get(workspace);
    this.#held.delete(workspace);
    await held?.file.discard();
    const path = this.#pathOf(workspace);
    await rm(path, { force: true }).catch((error: unknown) => {
      throw new Failure({
        category: "unavailable",
        message: `The workspace is removed, but the file that notes which files were open in it, ${path}, can't be deleted: ${error}. Delete it yourself.`,
      });
    });
  }

  /**
   * Of the open workspace, since no other one shows. Not as "unavailable": the
   * page would offer to try again, which is no help.
   */
  problems(): HostError[] {
    return [...this.#held].flatMap(([workspace, { problem }]) =>
      problem !== null && this.#store.isOpen(workspace)
        ? [{ category: "validation", message: problem.message }]
        : [],
    );
  }

  #heldFor(workspace: string): Held {
    const known = this.#held.get(workspace);
    if (known !== undefined) return known;
    const file = new SavedFile(
      {
        path: this.#pathOf(workspace),
        schema: viewState,
        holds: "which files were open in the workspace",
        renew: "open a file",
        whileRefused:
          "It tries again every few seconds, and until then it saves nothing that you open in this workspace. If the file can't be read for good, delete it: the app then writes it again.",
      },
      (problem) => {
        // Also in the log, since no page is left to show what fails at a quit.
        if (problem) console.error(problem.message);
        if (problem !== held.problem) this.#note(held, problem);
      },
    );
    const held: Held = { file, state: null, problem: null };
    this.#held.set(workspace, held);
    return held;
  }

  #note(held: Held, problem: HostError | null): void {
    held.problem = problem;
    this.#tell();
  }

  #pathOf(workspace: string): string {
    return join(this.#store.dataFolder, "view-states", `${workspace}.json`);
  }
}
