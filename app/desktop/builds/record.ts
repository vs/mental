import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { Failure } from "../failure.ts";
import { writeAtomically } from "../files/atomic.ts";
import { jsonFile } from "../files/json.ts";
import { modelFiles } from "./model-files.ts";

const inputs = z.strictObject({
  /**
   * The size and time of each file, by its path from the folder: one of the
   * project moves with it. Any other has its absolute path.
   */
  files: z.record(z.string(), z.string()),
  /** That of each installed package's `RECORD`, by its name and version. */
  packages: z.record(z.string(), z.string()),
});

const buildRecord = z.strictObject({
  format: z.literal(1),
  /** In milliseconds since 1970, as the end is. */
  startedAt: z.int(),
  /** `null` while it runs, and for good if the app was killed meanwhile. */
  endedAt: z.int().nullable(),
  outcome: z.enum(["running", "finished", "failed", "canceled"]),
  /** What it was started with; `null` if that couldn't be read. */
  inputs: inputs.nullable(),
});

export type Inputs = z.infer<typeof inputs>;
export type BuildRecord = z.infer<typeof buildRecord>;

const recordFile = jsonFile.pipe(buildRecord);

/** The newest build that the app ran in each folder, kept in its data folder. */
export class BuildRecords {
  readonly #folder: string;
  /** By the folder that a record is carried to. */
  readonly #carrying = new Map<string, Promise<void>>();

  constructor(dataFolder: string) {
    this.#folder = join(dataFolder, "builds");
  }

  fileOf(path: string): string {
    const name = createHash("sha256").update(path).digest("hex");
    return join(this.#folder, `${name}.json`);
  }

  /** One that can't be read counts as none: the app then claims less. */
  async read(path: string): Promise<BuildRecord | null> {
    await Promise.allSettled([this.#carrying.get(path)]);
    return this.#stored(path);
  }

  /**
   * Gives a folder the record of the one that its repository was in before, once
   * `ready` settles. Whoever reads the folder's record waits for that.
   */
  carry(from: string, to: string, ready: Promise<unknown>): Promise<void> {
    const carrying = ready.then(() => this.#carryNow(from, to));
    this.#carrying.set(to, carrying);
    return carrying;
  }

  /** A record that the folder has stays, unless its model is from a later build. */
  async #carryNow(from: string, to: string): Promise<void> {
    const record = await this.read(from);
    if (!record) return;
    const own = await this.#stored(to);
    if (own) {
      const { builtAt } = await modelFiles(to);
      const isOfRecord = builtAt !== null && builtAt >= record.startedAt;
      if (!isOfRecord || own.startedAt >= record.startedAt) return;
    }
    await this.write(to, record);
  }

  async #stored(path: string): Promise<BuildRecord | null> {
    const bytes = await readFile(this.fileOf(path)).catch(() => undefined);
    return recordFile.safeParse(bytes).data ?? null;
  }

  async write(path: string, record: BuildRecord | null): Promise<void> {
    const file = this.fileOf(path);
    try {
      if (record) await writeAtomically(file, JSON.stringify(record));
      else await rm(file, { force: true });
    } catch (error) {
      throw new Failure({
        category: "unavailable",
        message: `The app can't record the build in ${file}: ${error}. Free some space on that disk, or make the folder one you can write to, then build the model again.`,
      });
    }
  }
}
