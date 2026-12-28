import type * as fs from "node:fs";
import { renameSync } from "node:fs";
import { vi } from "vitest";

/**
 * Lets the next swap put a bundle away, and refuses to put another in its place
 * and to put it back. The test file has to spy on `node:fs`.
 */
export async function refuseNextSwap(): Promise<void> {
  const real = await vi.importActual<typeof fs>("node:fs");
  const refuse: typeof renameSync = (from, to) => {
    throw new Error(`EPERM: rename '${from}' -> '${to}'`);
  };
  vi.mocked(renameSync)
    .mockImplementationOnce(real.renameSync)
    .mockImplementationOnce(refuse)
    .mockImplementationOnce(refuse);
}
