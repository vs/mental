import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { inputsOf } from "../../desktop/builds/inputs.ts";
import { type BuildRecord, BuildRecords } from "../../desktop/builds/record.ts";

/** Leaves a model in a folder, and the record of the app's build that made it. */
export async function leaveBuild(
  records: BuildRecords,
  folder: string,
  outcome: BuildRecord["outcome"] = "finished",
): Promise<void> {
  const startedAt = Date.now();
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

/** The records of an app whose store `linkFolders` made below `root`. */
export const recordsBelow = (root: string) =>
  new BuildRecords(join(root, "data"));
