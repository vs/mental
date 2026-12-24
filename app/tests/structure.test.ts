import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { REAL_SYSTEM_MS } from "./support/limits.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const app = join(import.meta.dirname, "..");
let folder: string;

const cruiseReport = z.object({
  summary: z.object({
    violations: z.array(z.object({ rule: z.object({ name: z.string() }) })),
  }),
});

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "mental-structure-"));
  for (const file of [
    ".dependency-cruiser.cjs",
    "package.json",
    "tsconfig.json",
  ]) {
    await copyFile(join(app, file), join(folder, file));
  }
  for (const [name, entry] of [
    ["electron", { main: "dist/index.js" }],
    [
      "vite",
      {
        exports: {
          ".": { import: "./dist/index.js" },
          "./client": { types: "./client.d.ts" },
        },
      },
    ],
    ["react", { exports: { ".": { default: "./dist/index.js" } } }],
  ] as const) {
    const installed = join(folder, "node_modules", name);
    await mkdir(join(installed, "dist"), { recursive: true });
    await writeFile(
      join(installed, "package.json"),
      JSON.stringify({ name, version: "1.0.0", ...entry }),
    );
    await writeFile(join(installed, "dist/index.js"), "");
    await writeFile(join(installed, "client.d.ts"), "");
  }
});

afterEach(() => rm(folder, { recursive: true }));

async function rulesBrokenByImport(
  file: string,
  imported: string,
): Promise<string[]> {
  await mkdir(join(folder, file, ".."), { recursive: true });
  await writeFile(join(folder, file), `import "${imported}";\n`);
  const { stdout } = await promisify(execFile)(
    join(app, "node_modules/.bin/depcruise"),
    ["--config", ".dependency-cruiser.cjs", "--output-type", "json", "."],
    { cwd: folder, timeout: 30_000 },
  );
  const { summary } = cruiseReport.parse(JSON.parse(stdout));
  return summary.violations.map(({ rule }) => rule.name).sort();
}

test.each([
  ["ui/app.ts", "electron", ["not-to-dev-dep", "page-imports-no-electron"]],
  ["ui/app.ts", "node:fs", ["page-imports-no-node"]],
  ["ui/app.ts", "react", []],
  ["ui/app.ts", "vite", ["not-to-dev-dep"]],
  ["ui/app.ts", "vite/client", ["not-to-dev-dep"]],
  ["scripts/some.ts", "vite", ["not-to-dev-dep"]],
  ["desktop/main.ts", "electron", []],
  ["desktop/main.ts", "vite", ["desktop-not-to-dev-dep"]],
  ["tests/some.test.ts", "vite", []],
])("%s importing %s breaks %j", async (file, imported, rules) => {
  expect(await rulesBrokenByImport(file, imported)).toEqual(rules);
});
