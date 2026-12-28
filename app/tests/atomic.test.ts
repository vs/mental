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
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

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
    .poll(async () => (await readdir(folder)).length, {
      interval: 5,
      ...SYSTEM_WAIT,
    })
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
    `capitals.json.${id.toUpperCase()}.tmp`,
  ];
  for (const name of others) await writeFile(join(folder, name), "");
  await writeFile(join(folder, `state.json.${id}.tmp`), "");
  await mkdir(join(folder, `folder.json.${id}.tmp`));
  const before = await readdir(folder);
  expect(before, "each has a file of its own").toHaveLength(others.length + 4);
  await removeLeftovers(folder);
  expect((await readdir(folder)).sort()).toEqual(
    before.filter((name) => name !== `state.json.${id}.tmp`).sort(),
  );
});

test("a folder that isn't there has no leftovers", async () => {
  await expect(removeLeftovers(join(folder, "none"))).resolves.toBe(undefined);
});
