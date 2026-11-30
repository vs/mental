import type { Snapshot } from "../contract/snapshot.js";
import { initSync, snapshot_json } from "./pkg/mentaldbg.js";

/** One file of a project, by its path relative to the project directory. */
export type ProjectFile = { path: string; text: string };

/** What the core says when a project's files give no snapshot. */
export class CoreError extends Error {
  override name = "CoreError";
}

/** A request to the worker: build the snapshot of these files. */
export type Ask = { id: number; files: readonly ProjectFile[] };

/** The worker's reply to the ask with the same id. */
export type Reply =
  | { id: number; snapshot: Snapshot }
  | { id: number; error: string };

/** Starts the core from its WebAssembly bytes; the worker uses `init` instead. */
export function startCore(module: BufferSource): void {
  initSync({ module });
}

/**
 * The reply to `ask`: its files' snapshot, or the core's message saying what
 * is wrong and the fix. The core is mentaldbg's own, built from this commit,
 * so its JSON is inside the boundary and is not validated again.
 */
export function answer(ask: Ask): Reply {
  let json: string;
  try {
    json = snapshot_json(JSON.stringify(ask.files));
  } catch (message) {
    return { id: ask.id, error: String(message) };
  }
  return { id: ask.id, snapshot: JSON.parse(json) };
}
