import type { Model } from "../../host/contract.ts";
import { asFailure } from "../failure.ts";
import { diskIsSlow, startLimit } from "../limit.ts";
import { inputsOf } from "./inputs.ts";
import { modelState } from "./model.ts";
import { modelFiles } from "./model-files.ts";
import type { BuildRecords } from "./record.ts";

interface Connected {
  records: BuildRecords;
  /** What a build is writing has no state yet. */
  isBuilding: (path: string) => boolean;
  tell: (model: Model) => void;
  limitMs: number;
}

/** Tells how the model of each folder is that was once asked for. */
export class ModelMarks {
  readonly #connected: Connected;
  /** By folder, and whether to read again after that. */
  readonly #reading = new Map<string, { again: boolean }>();
  readonly #asked = new Set<string>();
  readonly #stopping = new AbortController();

  constructor(connected: Connected) {
    this.#connected = connected;
  }

  /** Reads a folder's model, once more after a read that goes on now. */
  read(path: string): void {
    this.#asked.add(path);
    const reading = this.#reading.get(path);
    if (reading) reading.again = true;
    else void this.#readNow(path);
  }

  /** Something in the folder isn't what it was. */
  changed(path: string): void {
    if (this.#asked.has(path)) this.read(path);
  }

  stop(): void {
    this.#stopping.abort();
  }

  async #readNow(path: string): Promise<void> {
    const reading = { again: true };
    this.#reading.set(path, reading);
    while (reading.again && !this.#stopping.signal.aborted) {
      reading.again = false;
      if (!this.#connected.isBuilding(path)) await this.#tellOf(path);
    }
    this.#reading.delete(path);
  }

  /** An answer that comes after the limit is told too. */
  async #tellOf(path: string): Promise<void> {
    const { tell, limitMs } = this.#connected;
    const unreadable = (message: string) =>
      tell({ state: "unreadable", path, message });
    const limit = startLimit(limitMs, () =>
      unreadable(diskIsSlow(`${limitMs / 1_000} s`)),
    );
    try {
      tell(await this.#modelIn(path));
    } catch (error) {
      if (this.#stopping.signal.aborted) return;
      unreadable(asFailure(error).message);
    } finally {
      limit.stop();
    }
  }

  async #modelIn(path: string): Promise<Model> {
    const files = await modelFiles(path);
    const record = await this.#connected.records.read(path);
    // The inputs can be many, so they are read only if they decide.
    let state = modelState(record, record?.inputs ?? null, files);
    if (state === "current") {
      const inputs = await inputsOf(path, this.#stopping.signal);
      state = modelState(record, inputs, files);
    }
    return state === "built-outside"
      ? { state, path, builtAt: files.builtAt as number }
      : { state, path };
  }
}
