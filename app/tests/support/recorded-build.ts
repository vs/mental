import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { inputsOf } from "../../desktop/builds/inputs.ts";
import { type BuildRecord, BuildRecords } from "../../desktop/builds/record.ts";

/** On Linux, the time of a file is up to a tick of the system behind the clock. */
const LONGEST_TICK_MS = 20;

/** Leaves a model in a folder, and the record of the app's build that made it. */
export async function leaveBuild(
  records: BuildRecords,
  folder: string,
  outcome: BuildRecord["outcome"] = "finished",
): Promise<void> {
  const startedAt = Date.now();
  await setTimeout(LONGEST_TICK_MS);
  const model = join(folder, ".mental/model");
  await mkdir(model, { recursive: true });
  await writeFile(join(model, "action.jsonl"), "{}\n");
  const { inputs } = await inputsOf(folder, new AbortController().signal);
  const endedAt = Date.now();
  await records.write(folder, {
    format: 1,
    startedAt,
    endedAt,
    outcome,
    inputs,
  });
}

/** The records of an app whose store `addFolders` made below `root`. */
export const recordsBelow = (root: string) =>
  new BuildRecords(join(root, "data"));
