import { isDeepStrictEqual } from "node:util";
import type { Model } from "../../host/contract.ts";
import type { ModelFiles } from "./model-files.ts";
import type { BuildRecord, Inputs } from "./record.ts";

export type ModelState = Exclude<Model["state"], "unreadable">;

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
