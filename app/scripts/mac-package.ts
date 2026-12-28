import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { packager } from "@electron/packager";
import checksums from "electron/checksums.json" with { type: "json" };
import electron from "electron/package.json" with { type: "json" };
import { z } from "zod";
import tools from "../desktop/tools.json" with { type: "json" };
import { type Crate, crateNotices, cratesOf } from "./crate-notices.ts";
import { drawIcon, NAME, run, swap } from "./electron-bundle.ts";
import {
  type BuildFolder,
  buildFolders,
  pinnedRust,
  refuseLocalPaths,
  rustFlagsHiding,
} from "./local-paths.ts";
import { bundledPackages, noticesOf } from "./notices.ts";
import { installTool } from "./tools.ts";

/** Named to Cargo, since the user's settings can name another. */
const RUST_TARGET = "aarch64-apple-darwin";
const PROGRAM_CRATE = "mental-mentalc";
/** What Electron's own app asks of macOS for apps in general. */
const UNUSED_PERMISSIONS = [
  "NSAppTransportSecurity",
  "NSAudioCaptureUsageDescription",
  "NSBluetoothAlwaysUsageDescription",
  "NSBluetoothPeripheralUsageDescription",
  "NSCameraUsageDescription",
  "NSMicrophoneUsageDescription",
];
const DOWNLOAD_LIMIT_MS = 10 * 60 * 1000;
const BUILD_LIMIT_MS = 60 * 60 * 1000;
const COMMAND_LIMIT_MS = 5 * 60 * 1000;
const COMMAND_BYTES = 256 * 1024 * 1024;

const CORRECT_CARGO =
  "Install Rust from rustup.rs if it's missing, correct what Cargo says";

/** Makes `dist/Mental.app` from the app's build, and gives its path. */
export async function packageApp(app: string): Promise<string> {
  const system = `${process.platform}-${process.arch}`;
  if (system !== "darwin-arm64") {
    throw new Error(
      `The package is made only on macOS with Apple silicon, and this is ${system}. Run \`pnpm start\` in app/ to use the app here.`,
    );
  }
  const packaged = join(app, `dist/${NAME}.app`);
  const staging = mkdtempSync(join(app, "dist/packaging-"));
  const replaced = join(staging, "replaced.app");
  try {
    const commit = await step(
      "read the commit",
      "Work in a checkout made with Git",
      () =>
        output(app, "git", ["describe", "--always", "--dirty", "--exclude=*"]),
    );
    console.log(`Packaging commit ${commit.trim()}`);
    const rust = await findRust(dirname(app));
    const folders = await step(
      "name the folders of this Mac",
      "Correct that",
      () => buildFolders(dirname(app), rust),
    );
    const notices = await collectNotices(
      app,
      staging,
      join(rust, "share/doc/rust"),
    );
    const [ty, mentalc] = await makePrograms(app, staging, folders);
    const made = await assemble(app, staging, [notices, ty, mentalc]);
    await removePermissions(made);
    await signWhole(made);
    await searchForPaths(made, folders, ty);
    await step(
      `put the app in ${packaged}`,
      "Check that this folder can be written",
      () =>
        existsSync(packaged)
          ? swap(made, packaged, replaced)
          : renameSync(made, packaged),
    );
    return packaged;
  } finally {
    const isOnlyPackage = existsSync(replaced) && !existsSync(packaged);
    if (!isOnlyPackage) rmSync(staging, { recursive: true });
  }
}

async function step<T>(
  goal: string,
  remedy: string,
  action: () => T | Promise<T>,
): Promise<T> {
  try {
    return await action();
  } catch (error) {
    throw new Error(
      `Can't ${goal}: ${error}\n${remedy}, then run \`pnpm package\` in app/.`,
      { cause: error },
    );
  }
}

function findRust(root: string): Promise<string> {
  const args = ["--print", "sysroot"];
  return step("find Rust", CORRECT_CARGO, () =>
    output(root, "rustc", args, pinnedRust()).trim(),
  );
}

function output(
  cwd: string,
  program: string,
  args: string[],
  env = process.env,
): string {
  return execFileSync(program, args, {
    cwd,
    env,
    encoding: "utf8",
    maxBuffer: COMMAND_BYTES,
    timeout: COMMAND_LIMIT_MS,
  });
}

async function collectNotices(
  app: string,
  staging: string,
  rustDocs: string,
): Promise<string> {
  const root = dirname(app);
  const notices = join(staging, "notices");
  mkdirSync(notices);
  const crates = await step("list the crates in mentalc", CORRECT_CARGO, () =>
    builtCrates(root),
  );
  await step(
    "collect the licenses of the crates",
    "If files of Rust's own are missing, use a Rust that rustup installed; otherwise correct what this names",
    () => {
      const texts = crateNotices(crates, rustDocs);
      writeFileSync(join(notices, "crates.txt"), texts);
      const library = join(rustDocs, "COPYRIGHT-library.html");
      cpSync(library, join(notices, "rust.html"));
    },
  );
  await step(
    "collect the licenses",
    "Run `pnpm install` in app/ and correct what this names",
    () => {
      const shipped = [
        { name: NAME, version: versionOf(app), folder: root },
        { name: "ty", version: tools.ty.version, folder: ruffFolder(crates) },
        ...bundledPackages(app),
      ];
      writeFileSync(join(notices, "packages.txt"), noticesOf(shipped));
      const dist = join(app, "node_modules/electron/dist");
      cpSync(join(dist, "LICENSE"), join(notices, "electron.txt"));
      cpSync(
        join(dist, "LICENSES.chromium.html"),
        join(notices, "chromium.html"),
      );
    },
  );
  return notices;
}

function versionOf(app: string): string {
  const manifest = readFileSync(join(app, "package.json"), "utf8");
  return z.object({ version: z.string() }).parse(JSON.parse(manifest)).version;
}

function builtCrates(root: string): Crate[] {
  const options = [
    ...["--format-version", "1", "--locked"],
    ...["--filter-platform", RUST_TARGET],
  ];
  const printed = output(root, "cargo", ["metadata", ...options], pinnedRust());
  return cratesOf(printed, PROGRAM_CRATE);
}

/** Ruff's sources, which ty is built from and whose license it has. */
function ruffFolder(crates: Crate[]): string {
  const crate = crates.find(({ name }) => name === "ruff_db");
  if (!crate) {
    throw new Error("mentalc no longer has ruff_db, whose folder has it");
  }
  return join(dirname(crate.manifest_path), "../..");
}

async function makePrograms(
  app: string,
  staging: string,
  folders: BuildFolder[],
): Promise<[ty: string, mentalc: string]> {
  const root = dirname(app);
  const target = join(root, "target");
  const ty = await step("get ty", "Correct that", () =>
    installTool(join(app, "node_modules/.cache/mental"), "ty", tools.ty),
  );
  const options = [
    ...["--package", PROGRAM_CRATE],
    ...["--target", RUST_TARGET],
    ...["--target-dir", target],
  ];
  const flags = await step("read Cargo's flags for Rust", CORRECT_CARGO, () =>
    rustFlagsHiding(folders, root, RUST_TARGET, join(staging, "probe")),
  );
  await step("build mentalc", CORRECT_CARGO, () =>
    execFileSync("cargo", ["build", "--release", "--locked", ...options], {
      cwd: root,
      env: { ...pinnedRust(), CARGO_ENCODED_RUSTFLAGS: flags },
      stdio: "inherit",
      timeout: BUILD_LIMIT_MS,
    }),
  );
  return [ty, join(target, RUST_TARGET, "release/mentalc")];
}

async function assemble(
  app: string,
  staging: string,
  resources: string[],
): Promise<string> {
  const root = dirname(app);
  const icon = join(staging, "icon.icns");
  await step(
    "draw the icon",
    "Check docs/images/icon.svg and the free space",
    () => drawIcon(join(root, "docs/images/icon.svg"), staging, icon),
  );
  const shipped = join(staging, "app");
  await step(
    "copy the app's build",
    "Run nothing else that builds the app meanwhile",
    () => copyShipped(app, shipped),
  );
  return step(
    "put the app together",
    "Check the network and the free space",
    async () => {
      const [folder] = await packager({
        dir: shipped,
        out: join(staging, "out"),
        tmpdir: staging,
        name: NAME,
        platform: "darwin",
        arch: "arm64",
        electronVersion: electron.version,
        download: {
          checksums,
          downloadOptions: { signal: AbortSignal.timeout(DOWNLOAD_LIMIT_MS) },
        },
        asar: false,
        prune: false,
        extraResource: resources,
        icon,
        appBundleId: "dev.mentalvm.mental",
        appCategoryType: "public.app-category.developer-tools",
        appCopyright: readFileSync(join(root, "LICENSE"), "utf8").trim(),
      });
      assert(
        folder !== undefined,
        "One system and processor give one package.",
      );
      return join(folder, `${NAME}.app`);
    },
  );
}

function copyShipped(app: string, copy: string): void {
  for (const part of ["package.json", "dist/desktop", "dist/ui"]) {
    cpSync(join(app, part), join(copy, part), { recursive: true });
  }
  for (const file of ["main.js", "preload.cjs", "watch-process.js"]) {
    if (!existsSync(join(copy, "dist/desktop", file))) {
      throw new Error(`${join(app, "dist/desktop")} lacks ${file}`);
    }
  }
}

function removePermissions(bundle: string): Promise<void> {
  const properties = join(bundle, "Contents/Info.plist");
  return step(
    "remove Electron's permissions",
    "If Electron no longer has the one named, take it out of `UNUSED_PERMISSIONS` in app/scripts/mac-package.ts",
    () => {
      for (const key of UNUSED_PERMISSIONS) {
        run("plutil", ["-remove", key, properties]);
      }
    },
  );
}

async function signWhole(bundle: string): Promise<void> {
  const mentalc = join(bundle, "Contents/Resources/mentalc");
  await step("sign the app", "Check the free space", () => {
    run("codesign", ["--force", "--sign", "-", mentalc]);
    run("codesign", ["--force", "--deep", "--sign", "-", bundle]);
  });
  await step(
    "check the signature",
    "Leave app/dist alone while the package is made",
    () => run("codesign", ["--verify", "--deep", "--strict", bundle]),
  );
}

/**
 * Leaves out the bundle's `ty` if it's still the one downloaded, whose checksum
 * is pinned: a path in it is of the machine that its makers built on.
 */
function searchForPaths(
  bundle: string,
  folders: BuildFolder[],
  ty: string,
): Promise<void> {
  const shipped = join(bundle, "Contents/Resources/ty");
  return step(
    "let others have the app",
    "Find what writes this path into the file, and make it leave the path out",
    () => {
      const isDownloaded = readFileSync(shipped).equals(readFileSync(ty));
      return refuseLocalPaths(
        bundle,
        folders.map(({ folder }) => folder),
        isDownloaded ? shipped : undefined,
      );
    },
  );
}
