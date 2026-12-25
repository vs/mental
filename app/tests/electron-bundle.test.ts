import type * as childProcess from "node:child_process";
import { execFileSync } from "node:child_process";
import type * as fs from "node:fs";
import { cpSync, renameSync } from "node:fs";
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { brandBundle, copyWithoutDock } from "../scripts/electron-bundle.ts";
import { copyForTests } from "./support/build.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { standIn } from "./support/stand-in.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:child_process", { spy: true });
vi.mock("node:fs", { spy: true });

const real = {
  ...(await vi.importActual<typeof childProcess>("node:child_process")),
  ...(await vi.importActual<typeof fs>("node:fs")),
};

let root: string;
let dist: string;
let bundle: string;

// macOS has the programs, and Linux, where the tests run too, has none.
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mental-bundle-"));
  dist = join(root, "dist");
  bundle = join(dist, "Electron.app");
  await mkdir(join(bundle, "Contents/MacOS"), { recursive: true });
  await mkdir(join(bundle, "Contents/Resources"));
  await writeFile(join(bundle, "Contents/Info.plist"), "Electron's\n");
  await writeFile(
    join(bundle, "Contents/Resources/electron.icns"),
    "Electron's\n",
  );
  await writeFile(join(bundle, "Contents/MacOS/Electron"), "program", {
    mode: 0o755,
  });
  await symlink("MacOS/Electron", join(bundle, "Contents/Current"));
  const programs = join(root, "programs");
  await standIn(
    join(programs, "sips"),
    'args="$*"; shift 8; echo "$args" > "$1"',
  );
  await standIn(join(programs, "iconutil"), '/bin/cat "$3"/* > "$5"');
  await standIn(join(programs, "plutil"), 'echo "$2=$4 $3" >> "$5"');
  await standIn(join(programs, "codesign"), 'echo "$*" > "$4/Contents/signed"');
  vi.stubEnv("PATH", programs);
});

afterEach(async () => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true });
});

const read = (path: string) => readFile(join(bundle, path), "utf8");

async function expectBranded() {
  const properties = await read("Contents/Info.plist");
  expect(properties).toContain("CFBundleName=Mental -string\n");
  expect(properties).toContain("CFBundleDisplayName=Mental -string\n");
  const drawn = await read("Contents/Resources/electron.icns");
  expect(
    drawn.replaceAll(/icon\.svg --out .*\/(.*)\.png/g, "$1").split("\n"),
  ).toEqual([
    "-s format png -z 128 128 icon_128x128",
    "-s format png -z 256 256 icon_128x128@2x",
    "-s format png -z 256 256 icon_256x256",
    "-s format png -z 512 512 icon_256x256@2x",
    "-s format png -z 512 512 icon_512x512",
    "-s format png -z 1024 1024 icon_512x512@2x",
    "",
  ]);
  expect(await read("Contents/signed")).toMatch(/^--force --sign - /);
  expect(await readlink(join(bundle, "Contents/Current"))).toBe(
    "MacOS/Electron",
  );
  const { mode } = await stat(join(bundle, "Contents/MacOS/Electron"));
  expect(mode & 0o777).toBe(0o755);
  expect(await readdir(dist)).toEqual(["Electron.app"]);
}

test("the bundle gets the app's name and icon, however often", async () => {
  brandBundle(bundle, "icon.svg");
  await expectBranded();
  brandBundle(bundle, "icon.svg");
  await expectBranded();
});

test("a file shared with another checkout is replaced, not written", async () => {
  const shared = join(root, "electron.icns");
  await link(join(bundle, "Contents/Resources/electron.icns"), shared);
  brandBundle(bundle, "icon.svg");
  expect(await readFile(shared, "utf8")).toBe("Electron's\n");
  await expectBranded();
});

test("two runs at once both end with a whole bundle", async () => {
  vi.mocked(execFileSync).mockImplementationOnce((...call) => {
    brandBundle(bundle, "icon.svg");
    return real.execFileSync(...call);
  });
  brandBundle(bundle, "icon.svg");
  await expectBranded();
});

test("a run fails when another one ends while it copies the bundle", async () => {
  vi.mocked(cpSync).mockImplementationOnce((...call) => {
    real.cpSync(...call);
    brandBundle(bundle, "icon.svg");
  });
  expect(() => brandBundle(bundle, "icon.svg")).toThrow("Another install");
  await expectBranded();
});

test("a run fails when the bundle is gone after it was copied", async () => {
  vi.mocked(cpSync).mockImplementationOnce((...call) => {
    real.cpSync(...call);
    real.renameSync(bundle, join(root, "elsewhere.app"));
  });
  expect(() => brandBundle(bundle, "icon.svg")).toThrow("Another install");
  expect(await readdir(dist)).toEqual([]);
});

test("a run that finds the bundle away fails and leaves the other be", async () => {
  vi.mocked(renameSync)
    .mockImplementationOnce(real.renameSync)
    .mockImplementationOnce((...call) => {
      expect(() => brandBundle(bundle, "icon.svg")).toThrow("ENOENT");
      real.renameSync(...call);
    });
  brandBundle(bundle, "icon.svg");
  await expectBranded();
});

test("a bundle that can't be put back is kept, and the error says where", async () => {
  const refuse: typeof renameSync = (from, to) => {
    throw new Error(`EPERM: rename '${from}' -> '${to}'`);
  };
  vi.mocked(renameSync)
    .mockImplementationOnce(real.renameSync)
    .mockImplementationOnce(refuse)
    .mockImplementationOnce(refuse);
  expect(() => brandBundle(bundle, "icon.svg")).toThrow("replaced.app");
  const [staging = ""] = await readdir(dist);
  const kept = join(dist, staging, "replaced.app/Contents/MacOS/Electron");
  expect(await readFile(kept, "utf8")).toBe("program");
});

test.each([
  ["sips fails", "sips", "echo no picture >&2; exit 13", "no picture"],
  ["iconutil fails", "iconutil", "exit 1", "iconutil"],
  ["plutil fails", "plutil", 'echo half > "$5"; exit 1', "plutil"],
  ["codesign fails", "codesign", "echo unsigned >&2; exit 1", "unsigned"],
  [
    "the finished copy can't take its place",
    "codesign",
    '/bin/rm -r "$4"',
    "ENOENT",
  ],
])("when %s, the bundle stays as it was", async (_, program, body, reason) => {
  await standIn(join(root, "programs", program), body);
  expect(() => brandBundle(bundle, "icon.svg")).toThrow(reason);
  expect(await read("Contents/Resources/electron.icns")).toBe("Electron's\n");
  expect(await read("Contents/Info.plist")).toBe("Electron's\n");
  expect(await read("Contents/Current")).toBe("program");
  expect(await readdir(join(bundle, "Contents"))).toEqual([
    "Current",
    "Info.plist",
    "MacOS",
    "Resources",
  ]);
  expect(await readdir(dist)).toEqual(["Electron.app"]);
});

test("a copy without a place in the Dock leaves the bundle as it was", async () => {
  const copy = join(root, "copy.app");
  copyWithoutDock(bundle, copy);
  expect(await readFile(join(copy, "Contents/Info.plist"), "utf8")).toBe(
    "Electron's\nLSUIElement=true -bool\nCFBundleIdentifier=dev.mentalvm.mental.test -string\n",
  );
  expect(await readFile(join(copy, "Contents/signed"), "utf8")).toBe(
    `--force --sign - ${copy}\n`,
  );
  expect(await readFile(join(copy, "Contents/MacOS/Electron"), "utf8")).toBe(
    "program",
  );
  expect(await read("Contents/Info.plist")).toBe("Electron's\n");
  expect(await readdir(join(bundle, "Contents"))).not.toContain("signed");
});

test("without Electron's bundle, the setup says what to run", () => {
  const bundle = join(root, "gone/Electron.app");
  expect(() => copyForTests(bundle, "unused")).toThrow(
    `There is no Electron at ${bundle}. Run \`pnpm run postinstall\` in app/, then the tests again.`,
  );
});

test("no program runs without a time limit", () => {
  brandBundle(bundle, "icon.svg");
  copyWithoutDock(bundle, join(root, "copy.app"));
  const limits = vi
    .mocked(execFileSync)
    .mock.calls.map(([, , options]) => options?.timeout);
  expect(limits).toEqual(Array(13).fill(60_000));
});
