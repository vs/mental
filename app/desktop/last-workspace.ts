import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { HostError, Reply } from "../host/contract.ts";
import { errorCode, Failure, folderFailure } from "./failure.ts";
import { writeAtomically } from "./files/atomic.ts";
import { jsonFile } from "./files/json.ts";

const recordFile = jsonFile.pipe(
  z.strictObject({ format: z.literal(1), workspace: z.uuid() }),
);

/** Which workspace was open last, in a file of its own in the data folder. */
export class LastWorkspace {
  readonly #dataFolder: string;
  readonly #path: string;

  constructor(dataFolder: string) {
    this.#dataFolder = dataFolder;
    this.#path = join(dataFolder, "last-workspace.json");
  }

  /** `null` when none was open yet. The workspace it names can be gone. */
  async read(): Promise<Reply<string | null>> {
    let bytes: Uint8Array;
    try {
      bytes = await readFile(this.#path);
    } catch (error) {
      const code = errorCode(error);
      if (code === "ENOENT") return { ok: true, value: null };
      if (code === "EISDIR") return { ok: false, error: this.#folderInTheWay };
      return this.#unreadable("unavailable", String(error));
    }
    const parsed = recordFile.safeParse(bytes);
    return parsed.success
      ? { ok: true, value: parsed.data.workspace }
      : this.#unreadable("validation", z.prettifyError(parsed.error));
  }

  async write(workspace: string): Promise<void> {
    const text = `${JSON.stringify({ format: 1, workspace }, null, 2)}\n`;
    try {
      await writeAtomically(this.#path, text);
    } catch (error) {
      if (errorCode(error) === "EISDIR") {
        throw new Failure(this.#folderInTheWay);
      }
      const folder = `The app's data folder ${this.#dataFolder}`;
      throw folderFailure(folder, "written", error);
    }
  }

  get #folderInTheWay(): HostError {
    return {
      category: "unavailable",
      message: `${this.#path} is a folder, and the app needs a file there to note which workspace was open last. Move that folder away, then open a workspace.`,
    };
  }

  #unreadable(
    category: "unavailable" | "validation",
    reason: string,
  ): Reply<never> {
    const message = `The app can't tell which workspace was open last, since ${this.#path} can't be read:\n${reason}\nOpen a workspace, and the app writes the file again.`;
    return { ok: false, error: { category, message } };
  }
}
