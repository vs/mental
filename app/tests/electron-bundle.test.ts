import { execFileSync } from "node:child_process";
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { brandBundle } from "../scripts/electron-bundle.ts";
import { standIn } from "./support/stand-in.ts";

vi.mock("node:child_process", { spy: true });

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
    'args="$*"; shift 11; echo "$args" > "$1"',
  );
  await standIn(join(programs, "iconutil"), '/bin/cat "$3"/* > "$5"');
  await standIn(join(programs, "plutil"), 'echo "$2=$4" >> "$5"');
  await standIn(join(programs, "codesign"), 'echo "$*" > "$4/Contents/signed"');
  vi.stubEnv("PATH", programs);
});

afterEach(async () => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true });
});

const read = (path: string) => readFile(join(bundle, path), "utf8");

async function expectBranded() {
  const properties = await read("Contents/Info.plist");
  expect(properties).toContain("CFBundleName=Mental\n");
  expect(properties).toContain("CFBundleDisplayName=Mental\n");
  expect(await read("Contents/Resources/electron.icns")).toMatch(
    /^-s format png -z 824 824 --padToHeightWidth 1024 1024 icon\.svg --out /,
  );
  expect(await read("Contents/signed")).toMatch(/^--force --sign - /);
  expect(await read("Contents/Current")).toBe("program");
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

test("what an ended run left is replaced", async () => {
  await mkdir(join(dist, "branding/Electron.app"), { recursive: true });
  await writeFile(join(dist, "branding/Electron.app/half"), "");
  brandBundle(bundle, "icon.svg");
  expect(await readdir(bundle)).toEqual(["Contents"]);
  await expectBranded();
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

test("no program runs without a time limit", () => {
  brandBundle(bundle, "icon.svg");
  const limits = vi
    .mocked(execFileSync)
    .mock.calls.map(([, , options]) => options?.timeout);
  expect(limits).toEqual([60_000, 60_000, 60_000, 60_000, 60_000]);
});
