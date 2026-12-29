import { join } from "node:path";
import type { Model } from "../../host/contract.ts";
import { isInside } from "../access.ts";
import { asFailure } from "../failure.ts";
import { diskIsSlow, startLimit } from "../limit.ts";
import { canChangeInputs, inputsOf } from "./inputs.ts";
import { modelState } from "./model.ts";
import { modelFiles } from "./model-files.ts";
import type { BuildRecords } from "./record.ts";

interface Connected {
  records: BuildRecords;
  /** What a build is writing has no state yet. */
  isBuilding: (path: string) => boolean;
  tell: (model: Model) => void;
  limitMs: number;
  /** From the end of a read to the next one that changes of files start. */
  betweenReadsMs?: number | undefined;
}

const BETWEEN_READS_MS = 1_000;

/** A folder whose model was asked for. */
interface Asked {
  path: string;
  /** Those with the inputs that decide its state, so none if none does. */
  folders: string[];
  isReading: boolean;
  /** Whether to read once more after the read that goes on, and when. */
  again: "at once" | "later" | undefined;
  readAt: number;
  waiting: NodeJS.Timeout | undefined;
  /** What was told while the disk doesn't answer. */
  slow: Model | undefined;
}

/** Tells how the model of each folder is that was once asked for. */
export class ModelMarks {
  readonly #connected: Connected;
  readonly #asked = new Map<string, Asked>();
  readonly #stopping = new AbortController();

  constructor(connected: Connected) {
    this.#connected = connected;
  }

  /** Reads a folder's model, once more after a read that goes on now. */
  read(path: string): void {
    const asked = this.#asked.get(path) ?? {
      path,
      folders: [],
      isReading: false,
      again: undefined,
      readAt: 0,
      waiting: undefined,
      slow: undefined,
    };
    this.#asked.set(path, asked);
    if (!asked.isReading) return void this.#readNow(asked);
    asked.again = "at once";
    if (asked.slow) this.#connected.tell(asked.slow);
  }

  /**
   * These paths in a repository aren't what they were, `""` for all of it. That
   * can matter to the model of another repository, which uses a library in it.
   */
  changed(repository: string, paths: string[]): void {
    const changed = paths.map((path) => join(repository, path));
    for (const asked of this.#asked.values()) {
      const matters = changed.some(
        (path) =>
          isInside(path, asked.path) || canChangeInputs(path, asked.folders),
      );
      if (matters) this.#readLater(asked);
    }
  }

  stop(): void {
    this.#stopping.abort();
  }

  #readLater(asked: Asked): void {
    if (asked.isReading) {
      asked.again ??= "later";
      return;
    }
    const { betweenReadsMs = BETWEEN_READS_MS } = this.#connected;
    const waitMs = asked.readAt + betweenReadsMs - performance.now();
    asked.waiting ??= setTimeout(
      () => this.#readNow(asked),
      Math.max(0, waitMs),
    );
  }

  async #readNow(asked: Asked): Promise<void> {
    clearTimeout(asked.waiting);
    asked.waiting = undefined;
    if (this.#stopping.signal.aborted) return;
    asked.isReading = true;
    asked.again = undefined;
    if (!this.#connected.isBuilding(asked.path)) await this.#tellOf(asked);
    asked.isReading = false;
    asked.readAt = performance.now();
    if (asked.again === "at once") void this.#readNow(asked);
    else if (asked.again === "later") this.#readLater(asked);
  }

  /** An answer that comes after the limit is told too. */
  async #tellOf(asked: Asked): Promise<void> {
    const { tell, limitMs } = this.#connected;
    const unreadable = (message: string): Model => ({
      state: "unreadable",
      path: asked.path,
      message,
    });
    const limit = startLimit(limitMs, () => {
      asked.slow = unreadable(diskIsSlow(`${limitMs / 1_000} s`));
      tell(asked.slow);
    });
    try {
      tell(await this.#modelOf(asked));
    } catch (error) {
      if (this.#stopping.signal.aborted) return;
      tell(unreadable(asFailure(error).message));
    } finally {
      limit.stop();
      asked.slow = undefined;
    }
  }

  async #modelOf(asked: Asked): Promise<Model> {
    const { path } = asked;
    asked.folders = [...new Set([path, ...asked.folders])];
    const files = await modelFiles(path);
    const record = await this.#connected.records.read(path);
    // The inputs can be many, so they are read only if they decide.
    let state = modelState(record, record?.inputs ?? null, files);
    let folders: string[] = [];
    if (state === "current") {
      const found = await inputsOf(path, this.#stopping.signal);
      state = modelState(record, found.inputs, files);
      folders = found.folders;
    }
    asked.folders = folders;
    return state === "built-outside"
      ? { state, path, builtAt: files.builtAt as number }
      : { state, path };
  }
}
