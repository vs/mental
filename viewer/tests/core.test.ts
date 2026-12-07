import { beforeAll, expect, test } from "vitest";
import type { Snapshot } from "../src/contract/snapshot.js";
import type { Source } from "../src/contract/project.js";
import { answer, startCore } from "../src/core/core.js";
import { snapshot_json } from "../src/core/pkg/mentaldbg.js";
import {
  coreModule,
  type Example,
  project,
  repositoryFile,
} from "./reference.js";

beforeAll(() => {
  startCore(coreModule());
});

function snapshot(files: readonly Source[]): Snapshot {
  const reply = answer({ id: 1, files });
  if ("error" in reply) {
    throw new Error(reply.error);
  }
  return reply.snapshot;
}

function error(files: readonly Source[]): string {
  const reply = answer({ id: 1, files });
  return "error" in reply ? reply.error : "no error";
}

test.each<Example>(["report-jobs", "report-jobs-java"])(
  "f4_wasm_snapshot_equals_native: %s",
  (example) => {
    const golden = repositoryFile(`mentaldbg/tests/golden/${example}.json`);
    expect(`${JSON.stringify(snapshot(project(example)))}\n`).toBe(golden);
  },
);

test("f3_core_error_carries_the_message", () => {
  const files = project("report-jobs").map((file) =>
    file.path === ".mental/model/format.json"
      ? { path: file.path, text: '{"version":1}\n' }
      : file,
  );
  expect(error(files)).toBe(
    "the model is in format version 1 and this build reads version 3; run `mentalc build` to write the model again",
  );
});

test("f3_a_missing_model_file_is_named", () => {
  const files = project("report-jobs").filter(
    (file) => file.path !== ".mental/model/pin.jsonl",
  );
  expect(error(files)).toBe(
    "the model has no `.mental/model/pin.jsonl`; run `mentalc build` to write the model again",
  );
});

test("a reply carries its ask's id", () => {
  const ok = answer({ id: 7, files: project("report-jobs") });
  expect(ok.id).toBe(7);
  expect("snapshot" in ok && ok.snapshot.root).toBe("reports");
  expect(answer({ id: 8, files: [] }).id).toBe(8);
});

test("the core refuses files that are not a list of paths and texts", () => {
  for (const json of ["[", '{"path":"a"}', '[{"path":"a"}]']) {
    expect(() => snapshot_json(json)).toThrow(
      /^the files handed to the core do not read: /,
    );
  }
});
