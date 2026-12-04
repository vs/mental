import { beforeAll, expect, test } from "vitest";
import { generate } from "../bench/generate.js";
import { answer, startCore } from "../src/core/core.js";
import { coreModule, project } from "./reference.js";

beforeAll(() => {
  startCore(coreModule());
});

/** report-jobs' files, with `path` holding `text`. */
function replaced(path: string, text: string) {
  return project("report-jobs").map((file) =>
    file.path === path ? { path, text } : file,
  );
}

test("the bench's model is one the core reads, with every site where it says", () => {
  const files = generate(12, 3);
  const reply = answer({ id: 1, files });
  if ("error" in reply) throw new Error(reply.error);
  const sites = reply.snapshot.nodes.filter((node) => node.kind === "site");
  expect(sites).toHaveLength(12);
  expect(new Set(sites.map((site) => site.anchor?.path))).toEqual(
    new Set(["src/gen/f0000.py", "src/gen/f0001.py", "src/gen/f0002.py"]),
  );
  for (const site of sites) {
    expect(site.anchor?.status, site.key).toEqual({ state: "exact" });
  }
});

test("sites that do not share evenly into the files are refused", () => {
  expect(() => generate(10, 3)).toThrow(
    "10 sites do not share evenly into 3 files",
  );
});

test("a model missing a file it repeats is refused", () => {
  const model = project("report-jobs").filter(
    (file) => file.path !== "uv.lock",
  );
  expect(() => generate(4, 2, model)).toThrow("the model has no uv.lock");
});

test("an anchor line that is no anchor is refused", () => {
  for (const line of [
    "5",
    "null",
    "{}",
    '{"id":1}',
    '{"id":"a"}',
    '{"id":"a","path":1}',
    '{"id":"a","path":"p"}',
    '{"id":"a","path":"p","quote":1}',
  ]) {
    expect(() =>
      generate(4, 2, replaced(".mental/anchors.jsonl", `${line}\n`)),
    ).toThrow(`not an anchor: ${line}`);
  }
});

test("a site with no anchor is refused", () => {
  for (const line of ['{"id":"r/unit:r/site:x"}', "{}"]) {
    expect(() =>
      generate(4, 2, replaced(".mental/model/site.jsonl", `${line}\n`)),
    ).toThrow(`a site with no anchor: ${line}`);
  }
});

test("a model with no sites is refused", () => {
  expect(() =>
    generate(4, 2, replaced(".mental/model/site.jsonl", "")),
  ).toThrow("the model has no sites");
});
