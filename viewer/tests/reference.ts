import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Snapshot } from "../src/contract/snapshot.js";
import type { ProjectFile } from "../src/core/core.js";

const repository = join(dirname(fileURLToPath(import.meta.url)), "../..");

export type Example = "report-jobs" | "report-jobs-java";

/** A file of the repository, by its path from the repository's root. */
export function repositoryFile(path: string): string {
  return readFileSync(join(repository, path), "utf8");
}

/**
 * The example's files as the viewer is handed them: its reference model laid
 * out as `.mental/`, an empty `diagnostics.jsonl`, and every file an anchor
 * names. The same layout as mentaldbg's `tests/reference` helper.
 */
export function project(example: Example): ProjectFile[] {
  const read = (path: string) => repositoryFile(`examples/${example}/${path}`);
  const anchors = read("model/anchors.jsonl");
  const files: ProjectFile[] = [
    { path: ".mental/model/format.json", text: '{"version":2}\n' },
    { path: ".mental/diagnostics.jsonl", text: "" },
    { path: ".mental/anchors.jsonl", text: anchors },
  ];
  for (const kind of ["build_unit", "pin", "site"]) {
    files.push({
      path: `.mental/model/${kind}.jsonl`,
      text: read(`model/${kind}.jsonl`),
    });
  }
  const anchored = new Set<string>();
  for (const line of anchors.split("\n").filter((line) => line !== "")) {
    const anchor: unknown = JSON.parse(line);
    if (
      typeof anchor === "object" &&
      anchor !== null &&
      "path" in anchor &&
      typeof anchor.path === "string"
    ) {
      anchored.add(anchor.path);
    }
  }
  for (const path of [...anchored].sort()) {
    files.push({ path, text: read(path) });
  }
  return files;
}

/**
 * The snapshot of an example, as mentaldbg's golden file holds it; the core
 * gives the same bytes (`tests/core.test.ts`).
 */
export function snapshotOf(example: Example): Snapshot {
  return JSON.parse(repositoryFile(`mentaldbg/tests/golden/${example}.json`));
}

/** The core as WebAssembly, as `mise run generate` built it. */
export function coreModule(): Uint8Array<ArrayBuffer> {
  return new Uint8Array(
    readFileSync(join(repository, "viewer/src/core/pkg/mentaldbg_bg.wasm")),
  );
}
