import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import * as fc from "fast-check";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { assertOnDisk } from "./support/on-disk.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const removals: string[] = [];

beforeEach(async () => {
  const folder = await mkdtemp(join(tmpdir(), "mental-on-disk-"));
  onTestFinished(async () => {
    const left = begun - ended;
    await rm(folder, { recursive: true });
    removals.push(`${left} rounds left`);
  });
});

let begun = 0;
let ended = 0;

const slowly = fc.asyncProperty(fc.nat(), async () => {
  begun += 1;
  await wait(60);
  ended += 1;
});

test.fails("a property on disk that its limit cuts off", async () => {
  await assertOnDisk(slowly);
}, 100);

test("a property that was cut off leaves nothing to the next test", async () => {
  expect(begun).toBeGreaterThan(0);
  expect(begun).toBeLessThan(50);
  expect(ended).toBe(begun);
  expect(removals).toEqual(["0 rounds left"]);
  const before = begun;
  await wait(150);
  expect(begun).toBe(before);
});

test("a property on disk still fails for what doesn't hold", async () => {
  const wrong = fc.asyncProperty(fc.nat(), async (each) => each < 5);
  await expect(assertOnDisk(wrong)).rejects.toThrow("Counterexample: [5]");
});
