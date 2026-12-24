import * as fc from "fast-check";
import { onTestFinished } from "vitest";

/**
 * Checks a property whose rounds use the disk. Vitest leaves a test that takes
 * too long running, so this ends its rounds before the next test begins, whose
 * folder they would otherwise change. The folder has to go in an
 * `onTestFinished` of a `beforeEach`, which runs after this one's: an
 * `afterEach` runs before it, while rounds still use the folder.
 */
export async function assertOnDisk<Ts>(
  property: fc.Property<Ts>,
  parameters: fc.Parameters<Ts> = {},
): Promise<void> {
  let over = false;
  const untilOver = fc.beforeEach(() => {
    if (over) throw new Error("The test is over.");
  });
  const checked = fc.assert(property, { ...parameters, plugins: [untilOver] });
  onTestFinished(async () => {
    over = true;
    await checked.catch(() => undefined);
  });
  await checked;
}
