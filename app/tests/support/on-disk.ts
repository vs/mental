import * as fc from "fast-check";
import { onTestFinished } from "vitest";

/**
 * Checks a property whose rounds use the disk. Vitest leaves a test that takes
 * too long running, so this ends its rounds before the next test begins, whose
 * folder they would otherwise change.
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
