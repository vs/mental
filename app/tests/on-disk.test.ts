import { setTimeout as wait } from "node:timers/promises";
import * as fc from "fast-check";
import { expect, test } from "vitest";
import { assertOnDisk } from "./support/on-disk.ts";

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
  const before = begun;
  await wait(150);
  expect(begun).toBe(before);
});

test("a property on disk still fails for what doesn't hold", async () => {
  const wrong = fc.asyncProperty(fc.nat(), async (each) => each < 5);
  await expect(assertOnDisk(wrong)).rejects.toThrow("Counterexample: [5]");
});
