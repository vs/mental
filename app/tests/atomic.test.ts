import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { removeLeftovers, writeAtomically } from "../desktop/files/atomic.ts";

vi.mock("node:fs/promises", { spy: true });

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "mental-atomic-"));
});

afterEach(() => rm(folder, { recursive: true }));

test("a crash before the rename leaves the old file, and the next start clears up", async () => {
  const path = join(folder, "state.json");
  await writeAtomically(path, "old");
  vi.mocked(rename).mockReturnValueOnce(new Promise(() => {}));
  void writeAtomically(join(folder, "crashed.json"), "new");
  await expect
    .poll(async () => (await readdir(folder)).length, { interval: 5 })
    .toBe(2);
  expect(await readFile(path, "utf8")).toBe("old");

  const id = "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c001";
  const others = [
    `${id}.tmp`,
    `.${id}.tmp`,
    `state.json.${id}.tmp.bak`,
    `state.json.${id}`,
    "state.json.tmp",
    "state.json.1234.tmp",
    `state.json.${id.toUpperCase()}.tmp`,
  ];
  for (const name of others) await writeFile(join(folder, name), "");
  await writeFile(join(folder, `state.json.${id}.tmp`), "");
  await mkdir(join(folder, `folder.json.${id}.tmp`));
  await removeLeftovers(folder);
  const left = await readdir(folder);
  const beingWritten = left.filter((name) => name.startsWith("crashed"));
  expect(beingWritten).toHaveLength(1);
  expect(left.filter((name) => !name.startsWith("crashed")).sort()).toEqual(
    [...others, "state.json", `folder.json.${id}.tmp`].sort(),
  );
});

test("a folder that isn't there has no leftovers", async () => {
  await expect(removeLeftovers(join(folder, "none"))).resolves.toBe(undefined);
});
