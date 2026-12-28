import { cpSync, renameSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Options, packager } from "@electron/packager";
import checksums from "electron/checksums.json" with { type: "json" };
import electron from "electron/package.json" with { type: "json" };
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import tools from "../desktop/tools.json" with { type: "json" };
import { packageApp } from "../scripts/mac-package.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { refuseNextSwap } from "./support/refused-swap.ts";
import {
  CRATES_IO,
  crate,
  metadataOf,
  writeRustDocs,
} from "./support/rust-crates.ts";
import { standIn } from "./support/stand-in.ts";
import { writeFiles } from "./support/written-files.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

vi.mock("node:fs", { spy: true });
vi.mock("@electron/packager", () => ({ packager: vi.fn() }));

const { platform, arch } = process;

let root: string;
let app: string;

const files = {
  LICENSE: "Copyright (c) 2026 Someone. All rights reserved.\n",
  ".git": "gitdir: elsewhere",
  "mentalc/Cargo.toml": "",
  "ruff/.git/HEAD": "",
  "ruff/LICENSE": "ty's license\n",
  "ruff/crates/ruff_db/Cargo.toml": "",
  "serde/LICENSE-MIT": "serde's license\n",
  "home/.cargo/config.toml": "",
  "target/release/mentalc": "an older build",
  "react/LICENSE": "react's license\n",
  "app/package.json": '{ "version": "0.1.0" }',
  "app/desktop/main.ts": "source",
  "app/dist/desktop/main.js": "the program",
  "app/dist/desktop/preload.cjs": "the preload script",
  "app/dist/desktop/watch-process.js": "the process that watches folders",
  "app/dist/desktop/chunk.js": "a part of the program",
  "app/dist/ui/index.html": "the page",
  "app/dist/ui/assets/page.js": "its script",
  "app/dist/electron-for-tests/Electron.app/a": "tests",
  "app/node_modules/react/index.js": "a package",
  "app/node_modules/electron/dist/LICENSE": "Electron's license\n",
  "app/node_modules/electron/dist/LICENSES.chromium.html": "Chromium's\n",
  [`app/node_modules/.cache/mental/ty-${tools.ty.version}/ty`]: "ty",
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mental-package-"));
  app = join(root, "app");
  await writeFiles(root, files);
  await writeRustDocs(join(root, "rust/share/doc/rust"));
  const crates = [
    crate(join(root, "mentalc"), { name: "mental-mentalc", source: null }),
    crate(join(root, "ruff/crates/ruff_db"), {
      source: "git+https://example.com/ruff?rev=12ab#12ab",
    }),
    crate(join(root, "serde"), { source: CRATES_IO }),
  ];
  const metadata = metadataOf(crates, { mentalc: ["ruff_db", "serde"] });
  await writeFile(join(root, "metadata"), metadata);
  const licenses = JSON.stringify({
    MIT: [{ name: "react", versions: ["19"], paths: [join(root, "react")] }],
  });
  await program("git", "echo 1234abcd-dirty");
  await program("pnpm", `echo '${licenses}'`);
  await program(
    "cargo",
    `[ "$1" = metadata ] && exec /bin/cat metadata
[ "$1" = check ] && printf -- '--cfg\\037of_the_user' > "$(/usr/bin/dirname "$5")/flags" && exit
echo "$CARGO_ENCODED_RUSTFLAGS" > flags
folder=target/aarch64-apple-darwin/release
/bin/mkdir -p $folder && echo built > $folder/mentalc`,
  );
  await program("rustc", `echo '${root}/rust'`);
  await program("sips", "");
  await program("iconutil", 'echo icon > "$5"');
  await program("codesign", "");
  await program("plutil", "");
  vi.stubEnv("PATH", join(root, "programs"));
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("CARGO_HOME", "");
  runOn("darwin", "arm64");
  vi.mocked(packager).mockImplementation(packLikeElectronPackager);
  vi.spyOn(console, "log").mockReturnValue();
});

afterEach(async () => {
  runOn(platform, arch);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.mocked(packager).mockReset();
  await rm(root, { recursive: true });
});

function runOn(system: string, processor: string) {
  Object.defineProperty(process, "platform", { value: system });
  Object.defineProperty(process, "arch", { value: processor });
}

function program(name: string, body: string) {
  return standIn(
    join(root, "programs", name),
    `echo "${name} $*" >> '${root}/ran'
echo "${name} \${RUSTUP_TOOLCHAIN-as pinned}" >> '${root}/toolchains'
${body}`,
  );
}

async function packLikeElectronPackager(options: Options) {
  const { dir, out, icon, extraResource } = options;
  const folder = join(out as string, "Mental-darwin-arm64");
  const resources = join(folder, "Mental.app/Contents/Resources");
  cpSync(dir, join(resources, "app"), { recursive: true });
  cpSync(icon as string, join(resources, "electron.icns"));
  for (const path of extraResource as string[]) {
    const name = path.slice(dirname(path).length);
    cpSync(path, join(resources, name), { recursive: true });
  }
  return [folder];
}

async function filesIn(folder: string) {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile())
    .map(({ parentPath, name }) =>
      join(parentPath, name).slice(folder.length + 1),
    )
    .toSorted();
}

const ran = () => readFile(join(root, "ran"), "utf8");
const packageFolder = () => join(app, "dist/Mental.app");

async function packagingFolders(): Promise<string[]> {
  const names = await readdir(join(app, "dist"));
  return names.filter((name) => name.startsWith("packaging"));
}

test("the package holds the app, its programs and the notices, no more", async () => {
  expect(await packageApp(app)).toBe(packageFolder());
  const resources = join(packageFolder(), "Contents/Resources");
  expect(await filesIn(resources)).toEqual([
    "app/dist/desktop/chunk.js",
    "app/dist/desktop/main.js",
    "app/dist/desktop/preload.cjs",
    "app/dist/desktop/watch-process.js",
    "app/dist/ui/assets/page.js",
    "app/dist/ui/index.html",
    "app/package.json",
    "electron.icns",
    "mentalc",
    "notices/chromium.html",
    "notices/crates.txt",
    "notices/electron.txt",
    "notices/packages.txt",
    "notices/rust.html",
    "ty",
  ]);
  const notices = await readFile(join(resources, "notices/packages.txt"));
  expect(String(notices)).toBe(
    `Mental 0.1.0\n\nCopyright (c) 2026 Someone. All rights reserved.\n\n${"-".repeat(80)}\n\nty ${tools.ty.version}\n\nty's license\n\n${"-".repeat(80)}\n\nreact 19\n\nreact's license\n`,
  );
  expect(await packagingFolders()).toEqual([]);
});

test("the package is named, and made from the pinned Electron", async () => {
  await packageApp(app);
  expect(packager).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      name: "Mental",
      appBundleId: "dev.mentalvm.mental",
      appCategoryType: "public.app-category.developer-tools",
      appCopyright: "Copyright (c) 2026 Someone. All rights reserved.",
      platform: "darwin",
      arch: "arm64",
      asar: false,
      electronVersion: electron.version,
      download: {
        checksums,
        downloadOptions: { signal: expect.any(AbortSignal) },
      },
    }),
  );
});

test("mentalc is built for release, and what is signed is checked", async () => {
  await packageApp(app);
  const commands = (await ran()).split("\n");
  expect(commands).toContain(
    `cargo build --release --locked --package mental-mentalc --target aarch64-apple-darwin --target-dir ${root}/target`,
  );
  const shipped = join(packageFolder(), "Contents/Resources/mentalc");
  expect(await readFile(shipped, "utf8")).toBe("built\n");
  const [{ out }] = vi.mocked(packager).mock.lastCall as [Options];
  const made = join(out as string, "Mental-darwin-arm64/Mental.app");
  expect(commands.filter((line) => line.startsWith("codesign"))).toEqual([
    `codesign --force --sign - ${made}/Contents/Resources/mentalc`,
    `codesign --force --deep --sign - ${made}`,
    `codesign --verify --deep --strict ${made}`,
  ]);
  expect(console.log).toHaveBeenCalledWith("Packaging commit 1234abcd-dirty");
});

test("F21 packages for others", async () => {
  await packageApp(app);
  const notices = join(packageFolder(), "Contents/Resources/notices");
  const crates = await readFile(join(notices, "crates.txt"), "utf8");
  for (const text of [
    "mental-mentalc 1.0.0: LICENSE of its repository\n\nCopyright (c) 2026",
    "ruff_db 1.0.0: LICENSE of its repository\n  https://example.com/ruff at commit 12ab\n\nty's license\n",
    "serde 1.0.0: LICENSE-MIT\n  https://crates.io/crates/serde/1.0.0\n\nserde's license\n",
    "Rust's standard library: MIT, as rust.html says\n\nstandard MIT\n",
  ]) {
    expect(crates).toContain(text);
  }
  expect(await readFile(join(notices, "rust.html"), "utf8")).toContain(
    "License: MIT OR Apache-2.0",
  );
  const flags = await readFile(join(root, "flags"), "utf8");
  expect(flags.trim().split("\x1f").slice(0, 2)).toEqual([
    "--cfg",
    "of_the_user",
  ]);
  for (const [folder, neutral] of [
    ["home", "/home"],
    ["home/.cargo", "/cargo"],
    ["rust", "/rust"],
    ["", "/mental"],
  ] as const) {
    expect(flags).toContain(
      `--remap-path-prefix=${join(root, folder)}=${neutral}`,
    );
  }
  expect(await ran()).toContain(
    "cargo metadata --format-version 1 --locked --filter-platform aarch64-apple-darwin\n",
  );
  expect(await ran()).toMatch(
    /^cargo check .* --target aarch64-apple-darwin --target-dir /m,
  );
});

test("Rust is the pinned one, whatever the environment names", async () => {
  vi.stubEnv("RUSTUP_TOOLCHAIN", "nightly");
  await packageApp(app);
  const used = await readFile(join(root, "toolchains"), "utf8");
  expect(
    used.split("\n").filter((line) => /^(rustc|cargo) /.test(line)),
  ).toEqual([
    "rustc as pinned",
    "cargo as pinned",
    "cargo as pinned",
    "cargo as pinned",
  ]);
});

test("the ty that was checked may name any folder, and no other file", async () => {
  const cached = join(
    app,
    `node_modules/.cache/mental/ty-${tools.ty.version}/ty`,
  );
  await writeFile(cached, `at ${root}/home/x`);
  await packageApp(app);
  const shipped = join(packageFolder(), "Contents/Resources/ty");
  expect(await readFile(shipped, "utf8")).toBe(`at ${root}/home/x`);
  await program(
    "codesign",
    `[ "$2" = --deep ] && echo more >> "$5/Contents/Resources/ty"; exit 0`,
  );
  await expect(packageApp(app)).rejects.toThrow(
    /Can't let others have the app: Error: \S+\/Contents\/Resources\/ty holds the path /,
  );
});

test("a Cargo folder that isn't there yet doesn't stop packaging", async () => {
  await rm(join(root, "home/.cargo"), { recursive: true });
  expect(await packageApp(app)).toBe(packageFolder());
});

test.each([
  ["home", "utf8"],
  ["home", "utf16le"],
  ["rust", "utf8"],
  ["", "utf8"],
] as const)(
  "a file of the app that holds a path in /%s in %s is named, and the last package stays",
  async (folder, encoding) => {
    await mkdir(packageFolder());
    const page = join(app, "dist/ui/assets/page.js");
    await writeFile(page, `at ${join(root, folder)}/x`, encoding);
    await expect(packageApp(app)).rejects.toThrow(
      /Can't let others have the app: Error: \S+\/Mental\.app\/Contents\/Resources\/app\/dist\/ui\/assets\/page\.js holds the path \S+\nFind what writes this path into the file, and make it leave the path out, then run `pnpm package` in app\/\./,
    );
    expect(await readdir(packageFolder())).toEqual([]);
    expect(await packagingFolders()).toEqual([]);
  },
);

test("a crate without a license text is named before anything is built", async () => {
  await rm(join(root, "serde/LICENSE-MIT"));
  await writeFile(join(root, "serde/README.md"), "");
  await expect(packageApp(app)).rejects.toThrow(
    `Can't collect the licenses of the crates: Error: serde 1.0.0 has no license text in ${root}/serde`,
  );
  expect(await ran()).not.toContain("cargo build");
});

test("a mentalc without ruff_db has no license for ty", async () => {
  const alone = metadataOf([
    crate(join(root, "mentalc"), { name: "mental-mentalc", source: null }),
  ]);
  await writeFile(join(root, "metadata"), alone);
  await expect(packageApp(app)).rejects.toThrow(
    "mentalc no longer has ruff_db, whose folder has it",
  );
});

test("the package asks for nothing the app doesn't use, before it is signed", async () => {
  await packageApp(app);
  const commands = (await ran()).split("\n");
  const removed = commands.flatMap(
    (line) =>
      /^plutil -remove (\S+) \S+\/Mental\.app\/Contents\/Info\.plist$/.exec(
        line,
      )?.[1] ?? [],
  );
  expect(removed.toSorted()).toEqual([
    "NSAppTransportSecurity",
    "NSAudioCaptureUsageDescription",
    "NSBluetoothAlwaysUsageDescription",
    "NSBluetoothPeripheralUsageDescription",
    "NSCameraUsageDescription",
    "NSMicrophoneUsageDescription",
  ]);
  const last = commands.findLastIndex((line) => line.startsWith("plutil"));
  const signed = commands.findIndex((line) => line.startsWith("codesign"));
  expect(last).toBeLessThan(signed);
});

test("a second package replaces the first", async () => {
  await mkdir(join(packageFolder(), "Contents"), { recursive: true });
  await writeFile(join(packageFolder(), "Contents/old"), "");
  await packageApp(app);
  expect(await readdir(join(packageFolder(), "Contents"))).toEqual([
    "Resources",
  ]);
  expect(await packagingFolders()).toEqual([]);
});

test("the only package left is kept, by the next run too", async () => {
  await mkdir(packageFolder());
  await writeFile(join(packageFolder(), "last"), "");
  await refuseNextSwap();
  const [, kept] =
    /rename '(\S+)' -> \S+\n/.exec(
      await packageApp(app).then(String, String),
    ) ?? [];
  expect(await readdir(String(kept))).toEqual(["last"]);
  await packageApp(app);
  expect(await readdir(packageFolder())).toEqual(["Contents"]);
  expect(await readdir(String(kept))).toEqual(["last"]);
});

test.each([
  ["git", "exit 1", "read the commit"],
  ["pnpm", "echo '{\"MIT\": [{}]}'", "collect the licenses"],
  ["rustc", "echo no toolchain >&2; exit 1", "find Rust"],
  ["rustc", "echo /no/such/rust", "name the folders of this Mac"],
  ["cargo", "echo '{\"packages\": []}'", "list the crates in mentalc"],
  [
    "cargo",
    '[ "$1" = metadata ] && exec /bin/cat metadata; exit 101',
    "read Cargo's flags for Rust",
  ],
  ["iconutil", "echo no icon >&2; exit 1", "draw the icon"],
  [
    "cargo",
    '[ "$1" = metadata ] && exec /bin/cat metadata; [ "$1" = check ] && : > "$(/usr/bin/dirname "$5")/flags" && exit; exit 101',
    "build mentalc",
  ],
  [
    "plutil",
    "echo no value to remove; exit 1",
    "remove Electron's permissions",
  ],
  ["codesign", "echo refused >&2; exit 1", "sign the app"],
  [
    "codesign",
    '[ "$1" != --verify ] || { echo altered >&2; exit 1; }',
    "check the signature",
  ],
])(
  "when %s fails (%s), the step is named and the last package stays",
  async (name, body, step) => {
    await mkdir(packageFolder());
    await writeFile(join(packageFolder(), "last"), "");
    await program(name, body);
    const failure = await packageApp(app).then(String, String);
    expect(failure).toContain(`Can't ${step}`);
    expect(failure).toContain("run `pnpm package` in app/.");
    expect(await readdir(packageFolder())).toEqual(["last"]);
    expect(await packagingFolders()).toEqual([]);
  },
);

test("a package that can't be replaced stays", async () => {
  await mkdir(packageFolder());
  await writeFile(join(packageFolder(), "last"), "");
  vi.mocked(renameSync).mockImplementationOnce(() => {
    throw new Error("EPERM");
  });
  await expect(packageApp(app)).rejects.toThrow(
    `Can't put the app in ${packageFolder()}: Error: EPERM\nCheck that this folder can be written, then run \`pnpm package\` in app/.`,
  );
  expect(await readdir(packageFolder())).toEqual(["last"]);
  expect(await packagingFolders()).toEqual([]);
});

test.each(["main.js", "preload.cjs", "watch-process.js"])(
  "no package is made from a build without %s",
  async (file) => {
    await rm(join(app, "dist/desktop", file));
    await expect(packageApp(app)).rejects.toThrow(
      `Can't copy the app's build: Error: ${app}/dist/desktop lacks ${file}\nRun nothing else that builds the app meanwhile, then run \`pnpm package\` in app/.`,
    );
    expect(packager).not.toHaveBeenCalled();
  },
);

test("a ty that can't be downloaded says what to do", async () => {
  await rm(join(app, "node_modules/.cache/mental"), { recursive: true });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("no network")));
  onTestFinished(() => void vi.unstubAllGlobals());
  await expect(packageApp(app)).rejects.toThrow(
    /Can't get ty: .*no network[\s\S]*run `pnpm package` in app\//,
  );
});

test("a program that isn't installed is named", async () => {
  await rm(join(root, "programs/cargo"));
  await expect(packageApp(app)).rejects.toThrow(/cargo ENOENT[\s\S]*rustup/);
});

test("an Electron that can't be had says what to do", async () => {
  vi.mocked(packager).mockRejectedValue(new Error("fetch failed"));
  await expect(packageApp(app)).rejects.toThrow(
    /Can't put the app together: Error: fetch failed\nCheck the network/,
  );
  expect(await packagingFolders()).toEqual([]);
});

test.each([
  ["linux", "arm64"],
  ["darwin", "x64"],
])("%s on %s makes no package", async (system, processor) => {
  runOn(system, processor);
  await expect(packageApp(app)).rejects.toThrow(
    `The package is made only on macOS with Apple silicon, and this is ${system}-${processor}. Run \`pnpm start\` in app/ to use the app here.`,
  );
  await expect(ran()).rejects.toThrow("ENOENT");
});
