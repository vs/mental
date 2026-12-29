import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { errorCode, Failure, folderFailure } from "./failure.ts";
import { absolutePath } from "./files/absolute-path.ts";
import { writeAtomically } from "./files/atomic.ts";
import { jsonFile } from "./files/json.ts";

const settingsFile = jsonFile.pipe(
  z.strictObject({
    format: z.literal(1),
    rustAnalyzer: absolutePath,
  }),
);

/** What the user chose for all workspaces, in a file in the data folder. */
export class Settings {
  readonly #dataFolder: string;
  readonly #path: string;

  constructor(dataFolder: string) {
    this.#dataFolder = dataFolder;
    this.#path = join(dataFolder, "settings.json");
  }

  /** The program the user picked, or `null` for the one on their PATH. */
  async rustAnalyzer(): Promise<string | null> {
    let bytes: Uint8Array;
    try {
      bytes = await readFile(this.#path);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw this.#unreadable("unavailable", String(error));
    }
    const parsed = settingsFile.safeParse(bytes);
    if (parsed.success) return parsed.data.rustAnalyzer;
    throw this.#unreadable("validation", z.prettifyError(parsed.error));
  }

  /** Leaves a file that can't be read as it is: it may hold more. */
  async setRustAnalyzer(program: string): Promise<void> {
    await this.rustAnalyzer();
    const settings = { format: 1, rustAnalyzer: program };
    const text = `${JSON.stringify(settings, null, 2)}\n`;
    try {
      await writeAtomically(this.#path, text);
    } catch (error) {
      const folder = `The app's data folder ${this.#dataFolder}`;
      throw folderFailure(folder, "written", error);
    }
  }

  #unreadable(category: "unavailable" | "validation", reason: string): Failure {
    return new Failure({
      category,
      message: `The app can't tell which rust-analyzer you picked, since ${this.#path} can't be read, and it leaves the file as it is:\n${reason}\nCorrect the file, or move it out of the folder, then try again.`,
    });
  }
}
