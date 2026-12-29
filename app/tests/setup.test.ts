import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import { REAL_SYSTEM_MS } from "./support/limits.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("tsconfig is strict", () => {
  const config = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8"));
  expect(config.compilerOptions.strict).toBe(true);
  expect(config.compilerOptions.noUncheckedIndexedAccess).toBe(true);
});
