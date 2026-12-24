import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:child_process", { spy: true });

let programs: string;
let printed: string[];

beforeEach(async () => {
  programs = await mkdtemp(join(tmpdir(), "mental-postinstall-"));
  vi.stubEnv("PATH", programs);
  printed = [];
  vi.spyOn(console, "error").mockImplementation((line) => {
    printed.push(line);
  });
  vi.resetModules();
});

afterEach(async () => {
  process.exitCode = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(programs, { recursive: true });
});

/** A stand-in program that records its arguments and exits with `code`. */
function program(name: string, code: number) {
  const script = `#!/bin/sh\necho "${name} $*" >> "${programs}/ran"\nexit ${code}\n`;
  return writeFile(join(programs, name), script, { mode: 0o755 });
}

async function postinstall() {
  await import("../scripts/postinstall.ts");
  return readFile(join(programs, "ran"), "utf8");
}

test("installing downloads Electron and the test browser", async () => {
  await program("install-electron", 0);
  await program("playwright", 0);
  expect(await postinstall()).toBe(
    "install-electron \nplaywright install --only-shell chromium\n",
  );
  const limits = vi
    .mocked(execFileSync)
    .mock.calls.map(([, , options]) => options?.timeout);
  expect(limits).toEqual([600_000, 600_000]);
  expect(process.exitCode).toBeUndefined();
  expect(printed).toEqual([]);
});

test.each([
  ["Electron", 1, 0],
  ["Chromium", 0, 1],
])("a failed download of %s is named", async (name, electron, browser) => {
  await program("install-electron", electron);
  await program("playwright", browser);
  await postinstall();
  expect(process.exitCode).toBe(1);
  expect(printed).toEqual([expect.stringContaining(`Can't download ${name}`)]);
  expect(printed[0]).toContain("pnpm run postinstall");
});

test("a download program that can't start is named", async () => {
  await program("install-electron", 0);
  await postinstall();
  expect(process.exitCode).toBe(1);
  expect(printed).toEqual([expect.stringContaining("playwright ENOENT")]);
});
