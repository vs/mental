import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { brandBundle } from "../scripts/electron-bundle.ts";
import type * as realTools from "../scripts/tools.ts";
import { installTool, tools } from "../scripts/tools.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:child_process", { spy: true });
vi.mock("../scripts/electron-bundle.ts", () => ({ brandBundle: vi.fn() }));
vi.mock("../scripts/tools.ts", async (original) => ({
  ...(await original<typeof realTools>()),
  installTool: vi.fn(),
}));

const { platform } = process;

const app = join(import.meta.dirname, "..");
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
  runOn(platform);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(programs, { recursive: true });
});

function runOn(system: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { value: system });
}

function standInProgram(name: string, exitCode: number) {
  const script = `#!/bin/sh\necho "${name} $*" >> "${programs}/ran"\nexit ${exitCode}\n`;
  return writeFile(join(programs, name), script, { mode: 0o755 });
}

async function postinstall() {
  await import("../scripts/postinstall.ts");
  return readFile(join(programs, "ran"), "utf8");
}

test("installing downloads Electron, the test browser and the tools", async () => {
  await standInProgram("install-electron", 0);
  await standInProgram("playwright", 0);
  expect(await postinstall()).toBe(
    "install-electron \nplaywright install --only-shell chromium\n",
  );
  const limits = vi
    .mocked(execFileSync)
    .mock.calls.map(([, , options]) => options?.timeout);
  expect(limits).toEqual([600_000, 600_000]);
  const cache = join(app, "node_modules/.cache/mental");
  expect(vi.mocked(installTool).mock.calls).toEqual([
    [cache, "ty", tools.ty],
    [cache, "rust-analyzer", tools["rust-analyzer"]],
  ]);
  expect(process.exitCode).toBeUndefined();
  expect(printed).toEqual([]);
});

test.each([
  ["Electron", 1, 0],
  ["Chromium", 0, 1],
])("a failed download of %s is named", async (name, electron, browser) => {
  await standInProgram("install-electron", electron);
  await standInProgram("playwright", browser);
  await postinstall();
  expect(process.exitCode).toBe(1);
  expect(printed).toEqual([expect.stringContaining(`Can't download ${name}`)]);
  expect(printed[0]).toContain("pnpm run postinstall");
});

test("a tool that can't be downloaded is named, and the next is tried", async () => {
  vi.mocked(installTool).mockRejectedValueOnce(
    new Error("a.gz is gone. Do this."),
  );
  await standInProgram("install-electron", 0);
  await standInProgram("playwright", 0);
  await postinstall();
  expect(installTool).toHaveBeenCalledTimes(2);
  expect(process.exitCode).toBe(1);
  expect(printed).toEqual([
    "Can't download ty: Error: a.gz is gone. Do this.\nThen run `pnpm run postinstall` in app/.",
  ]);
});

test("a download program that can't start is named", async () => {
  await standInProgram("install-electron", 0);
  await postinstall();
  expect(process.exitCode).toBe(1);
  expect(printed).toEqual([expect.stringContaining("playwright ENOENT")]);
});

test.each([
  ["on macOS, Electron gets the app's name and icon", "darwin", 0, 1],
  ["on Linux, Electron is left as it is", "linux", 0, 0],
  ["an Electron that isn't there gets no name", "darwin", 1, 0],
] as const)("%s", async (_, system, download, times) => {
  runOn(system);
  await standInProgram("install-electron", download);
  await standInProgram("playwright", 0);
  await postinstall();
  expect(brandBundle).toHaveBeenCalledTimes(times);
  if (times) {
    expect(brandBundle).toHaveBeenCalledWith(
      join(app, "node_modules/electron/dist/Electron.app"),
      join(app, "../docs/images/icon.svg"),
    );
  }
});

test("a failed change of Electron says what to do", async () => {
  runOn("darwin");
  vi.mocked(brandBundle).mockImplementation(() => {
    throw new Error("no space left");
  });
  await standInProgram("install-electron", 0);
  await standInProgram("playwright", 0);
  expect(await postinstall()).toContain("playwright install");
  expect(process.exitCode).toBe(1);
  expect(printed).toEqual([
    "Can't give Electron the app's name and icon: Error: no space left\nLet other installs end, check the free space and that app/node_modules can be written, then run `pnpm run postinstall` in app/.",
  ]);
});
