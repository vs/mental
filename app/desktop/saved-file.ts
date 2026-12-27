import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { prettifyError, type z } from "zod";
import type { HostError, Reply } from "../host/contract.ts";
import { errorCode, Failure, folderFailure } from "./failure.ts";
import { writeAtomically } from "./files/atomic.ts";
import { jsonFile } from "./files/json.ts";

interface About<T> {
  path: string;
  schema: z.ZodType<T>;
  /** What the file notes, to go on after "can't tell". */
  holds: string;
  /** What the user does to have the file written again, such as "move it". */
  renew: string;
}

/** A value in a file of its own in the app's data folder. */
export class SavedFile<T> {
  readonly #about: About<T>;

  constructor(about: About<T>) {
    this.#about = about;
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
      return this.#unreadable("unavailable", error);
    }
    const parsed = jsonFile.pipe(schema).safeParse(bytes);
    return parsed.success
      ? { ok: true, value: parsed.data }
      : this.#unreadable("validation", prettifyError(parsed.error));
  }

  async write(value: T): Promise<void> {
    const { path } = this.#about;
    try {
      await writeAtomically(path, `${JSON.stringify(value, null, 2)}\n`);
    } catch (error) {
      if (errorCode(error) === "EISDIR") {
        throw new Failure(this.#folderInTheWay);
      }
      const folder = `The app's data folder ${dirname(path)}`;
      throw folderFailure(folder, "written", error);
    }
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
  ): Reply<never> {
    const { path, holds, renew } = this.#about;
    const message = `The app can't tell ${holds}, since ${path} can't be read:\n${reason}\n${sentence(renew)}, and the app writes the file again.`;
    return { ok: false, error: { category, message } };
  }
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
