import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { bundledPackages, noticesOf } from "../scripts/notices.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { standIn } from "./support/stand-in.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const app = join(import.meta.dirname, "..");
let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "mental-notices-"));
});

afterEach(() => rm(folder, { recursive: true }));

async function packageWith(name: string, files: Record<string, string>) {
  const path = join(folder, name);
  await mkdir(path);
  for (const [file, text] of Object.entries(files)) {
    await writeFile(join(path, file), text);
  }
  return { name, version: "1.0.0", folder: path };
}

test("the app's packages come with their licenses, lucide-react's too", () => {
  const packages = bundledPackages(app);
  const names = packages.map(({ name }) => name);
  expect(names).toEqual(names.toSorted());
  for (const name of ["@lezer/common", "react", "scheduler", "smol-toml"]) {
    expect(names).toContain(name);
  }
  expect(names).not.toContain("electron");
  const notices = noticesOf(packages);
  expect(notices).toMatch(
    /^lucide-react 1\.96\.0\n\nISC License\n[\s\S]*?Permission to use, copy, modify/m,
  );
  expect(notices).toMatch(
    /^vscode-jsonrpc [\d.]+\n[\s\S]*?NOTICES AND INFORMATION/m,
  );
});

test("each version of a package comes with its own license", async () => {
  const [old, now] = await Promise.all([
    packageWith("old", { LICENSE: "MIT\n" }),
    packageWith("now", { LICENSE: "Apache\n" }),
  ]);
  const listed = {
    MIT: [
      {
        name: "two",
        versions: ["1.0.0", "2.0.0"],
        paths: [old.folder, now.folder],
      },
    ],
  };
  await standIn(join(folder, "pnpm"), `echo '${JSON.stringify(listed)}'`);
  vi.stubEnv("PATH", folder);
  onTestFinished(() => void vi.unstubAllEnvs());
  expect(noticesOf(bundledPackages(app))).toBe(
    `two 1.0.0\n\nMIT\n\n${"-".repeat(80)}\n\ntwo 2.0.0\n\nApache\n`,
  );
});

test("every license and notice of a package is taken, whatever its name", async () => {
  const one = await packageWith("one", {
    "LICENSE-MIT": "mit\n",
    "licence.md": "apache\n",
    NOTICE: "thanks\n",
    "README.md": "read me\n",
  });
  const two = await packageWith("two", { COPYING: "\n\ncopy it\n\n" });
  expect(noticesOf([one, two])).toBe(
    `one 1.0.0\n\nmit\n\nthanks\n\napache\n\n${"-".repeat(80)}\n\ntwo 1.0.0\n\ncopy it\n`,
  );
});

test.each([
  ["no license file", { "README.md": "MIT", NOTICE: "thanks" }],
  ["an empty license file", { LICENSE: " \n" }],
])("a package with %s is refused by name", async (_, files) => {
  const none = await packageWith("none", files);
  expect(() => noticesOf([none])).toThrow(
    `none 1.0.0 has no license text in ${none.folder}`,
  );
});
