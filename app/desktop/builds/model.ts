import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Model } from "../../host/contract.ts";
import { Failure, isMissing } from "../failure.ts";
import type { BuildRecord, Inputs } from "./record.ts";

export type ModelState = Exclude<Model["state"], "unreadable">;

export interface ModelFiles {
  /** When the newest was written, or `null` if there are no records. */
  builtAt: number | null;
}

/** `inputs` are those of now, or `null` if they can't be read. */
export function modelState(
  record: BuildRecord | null,
  inputs: Inputs | null,
  { builtAt }: ModelFiles,
): ModelState {
  if (builtAt === null) return "none";
  if (record === null) return "built-outside";
  const { endedAt, outcome } = record;
  if (endedAt === null) return "may-be-incomplete";
  if (builtAt > endedAt) return "built-outside";
  if (outcome !== "finished") return "may-be-incomplete";
  const areSame = inputs !== null && isDeepStrictEqual(inputs, record.inputs);
  return areSame ? "current" : "out-of-date";
}

/** Of the model in a repository's folder. */
export async function modelFiles(folder: string): Promise<ModelFiles> {
  const model = join(folder, ".mental/model");
  try {
    const names = await readdir(model);
    const found = await Promise.all(
      names
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => stat(join(model, name))),
    );
    // A kind of record without one has an empty file.
    const hasRecords = found.some(({ size }) => size > 0);
    const times = found.map(({ mtimeMs }) => Math.floor(mtimeMs));
    return { builtAt: hasRecords ? Math.max(...times) : null };
  } catch (error) {
    if (isMissing(error)) return { builtAt: null };
    throw new Failure({
      category: "unavailable",
      message: `${model} can't be read: ${error}. Make it a folder you can read, then build the model again.`,
    });
  }
}
