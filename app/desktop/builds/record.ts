import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { Failure } from "../failure.ts";
import { writeAtomically } from "../files/atomic.ts";
import { jsonFile } from "../files/json.ts";

const inputs = z.strictObject({
  /** The size and time of each file, by its absolute path. */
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

  constructor(dataFolder: string) {
    this.#folder = join(dataFolder, "builds");
  }

  fileOf(path: string): string {
    const name = createHash("sha256").update(path).digest("hex");
    return join(this.#folder, `${name}.json`);
  }

  /** One that can't be read counts as none: the app then claims less. */
  async read(path: string): Promise<BuildRecord | null> {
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
