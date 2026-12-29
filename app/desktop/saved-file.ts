import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { prettifyError, type z } from "zod";
import type { HostError, Reply } from "../host/contract.ts";
import { asFailure, errorCode, Failure, folderFailure } from "./failure.ts";
import { writeAtomically } from "./files/atomic.ts";
import { jsonFile } from "./files/json.ts";
import { answerWithin } from "./limit.ts";

/** Leaves time to write within a second of the change. */
export const SAVE_DELAY_MS = 750;

interface About<T> {
  path: string;
  schema: z.ZodType<T>;
  /** What the file notes, to go on after "can't tell". */
  holds: string;
  /** What the user does to have the file written again, such as "move it". */
  renew: string;
  /**
   * What happens while the disk doesn't give the file, if the file isn't just
   * written again: it can be sound.
   */
  whileRefused?: string;
}

/** A value in a file of its own in the app's data folder. */
export class SavedFile<T> {
  readonly #about: About<T>;
  readonly #tell: (problem: HostError | null) => void;
  #timer: NodeJS.Timeout | undefined;
  #unsaved: { value: T } | undefined;
  #due: { value: T } | undefined;
  #writing: Promise<void> | undefined;
  #isFailing = false;

  /** `tell` hears why saves fail, once, and `null` for each that doesn't. */
  constructor(
    about: About<T>,
    tell: (problem: HostError | null) => void = () => {},
  ) {
    this.#about = about;
    this.#tell = tell;
  }

  /** `null` when nothing was written yet. */
  async read(): Promise<Reply<T | null>> {
    const { path, schema } = this.#about;
    let bytes: Uint8Array;
    try {
      bytes = await readFile(path);
    } catch (error) {
      const code = errorCode(error);
      if (code === "ENOENT") return { ok: true, value: null };
      if (code === "EISDIR") return { ok: false, error: this.#folderInTheWay };
      return this.#unreadable("unavailable", error, this.#about.whileRefused);
    }
    const parsed = jsonFile.pipe(schema).safeParse(bytes);
    return parsed.success
      ? { ok: true, value: parsed.data }
      : this.#unreadable("validation", prettifyError(parsed.error));
  }

  /** Gives up a read that the disk doesn't answer in time. */
  async readWithin(limitMs: number): Promise<Reply<T | null>> {
    const isSlow = (limit: string) =>
      this.#cantTell(`took longer than ${limit} to read. ${this.#renewal}`);
    try {
      return await answerWithin(limitMs, isSlow, () => this.read());
    } catch (error) {
      const { category, message } = asFailure(error);
      return { ok: false, error: { category, message } };
    }
  }

  async write(value: T): Promise<void> {
    const { path, renew } = this.#about;
    try {
      await writeAtomically(path, `${JSON.stringify(value, null, 2)}\n`);
    } catch (error) {
      if (errorCode(error) === "EISDIR") {
        throw new Failure(this.#folderInTheWay);
      }
      const folder = `The app's data folder ${dirname(path)}`;
      throw folderFailure(folder, "written", error, renew);
    }
  }

  /** Writes the value within a second, unless a newer one comes until then. */
  save(value: T): void {
    this.#unsaved = { value };
    this.#timer ??= setTimeout(() => this.flush(), SAVE_DELAY_MS);
  }

  /**
   * Begins at once to write what isn't written yet, so that a quit sees a write
   * under way and waits for it. Settles once all of it was tried; if `tell`
   * throws, rejects with that, and the next flush goes on.
   */
  flush(): Promise<void> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#unsaved !== undefined) {
      this.#due = this.#unsaved;
      this.#unsaved = undefined;
    }
    if (this.#due !== undefined) this.#writing ??= this.#writeDue();
    return this.#writing ?? Promise.resolve();
  }

  /**
   * Forgets what isn't written yet. Once it settles, nothing writes the file
   * until the next `save`, so that the file can be deleted.
   */
  async discard(): Promise<void> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#unsaved = undefined;
    this.#due = undefined;
    await Promise.allSettled([this.#writing]);
    // A write that failed meanwhile has kept its value.
    this.#unsaved = undefined;
  }

  /** One write at a time, or an older value could be the last to arrive. */
  async #writeDue(): Promise<void> {
    try {
      while (this.#due !== undefined) {
        const due = this.#due;
        this.#due = undefined;
        await this.#tryToWrite(due);
      }
    } finally {
      this.#writing = undefined;
    }
  }

  async #tryToWrite(due: { value: T }): Promise<void> {
    try {
      await this.write(due.value);
    } catch (error) {
      if (this.#due === undefined) this.#unsaved ??= due;
      if (this.#isFailing) return;
      this.#isFailing = true;
      const message = this.#unwritten(error);
      // No page is left to show what fails at a quit.
      console.error(message);
      this.#tell({ category: "unavailable", message });
      return;
    }
    this.#isFailing = false;
    this.#tell(null);
  }

  #unwritten(error: unknown): string {
    if (error instanceof Failure) return error.message;
    const { path, renew } = this.#about;
    return `${path} can't be written: ${error}. ${sentence(renew)}, and the app tries again.`;
  }

  get #folderInTheWay(): HostError {
    const { path, holds, renew } = this.#about;
    return {
      category: "unavailable",
      message: `${path} is a folder, and the app needs a file there to note ${holds}. Move that folder away, then ${renew}.`,
    };
  }

  #unreadable(
    category: "unavailable" | "validation",
    reason: unknown,
    then = this.#renewal,
  ): Reply<never> {
    const message = this.#cantTell(`can't be read:\n${reason}\n${then}`);
    return { ok: false, error: { category, message } };
  }

  #cantTell(why: string): string {
    const { path, holds } = this.#about;
    return `The app can't tell ${holds}, since ${path} ${why}`;
  }

  get #renewal(): string {
    return `${sentence(this.#about.renew)}, and the app writes the file again.`;
  }
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
