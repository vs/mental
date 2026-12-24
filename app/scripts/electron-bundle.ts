import { execFileSync } from "node:child_process";
import {
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";

const NAME = "Mental";
const LIMIT_MS = 60 * 1000;

export function brandBundle(bundle: string, icon: string) {
  const staging = mkdtempSync(join(dirname(bundle), "branding-"));
  const replaced = join(staging, "replaced.app");
  try {
    const copy = join(staging, "Electron.app");
    cpSync(bundle, copy, {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
    const properties = join(copy, "Contents/Info.plist");
    for (const key of ["CFBundleName", "CFBundleDisplayName"]) {
      run("plutil", ["-replace", key, "-string", NAME, properties]);
    }
    drawIcon(icon, staging, join(copy, "Contents/Resources/electron.icns"));
    run("codesign", ["--force", "--sign", "-", copy]);
    swap(copy, bundle, replaced);
  } finally {
    const isOnlyBundle = existsSync(replaced) && !existsSync(bundle);
    if (!isOnlyBundle) rmSync(staging, { recursive: true });
  }
}

// macOS puts an icon that has a small size of its own on a gray tile, so the
// icon has only the largest one. Its tile takes 824 of the 1024 pixels, as
// Apple's icon grid has it.
function drawIcon(icon: string, staging: string, target: string) {
  const sizes = join(staging, "icon.iconset");
  mkdirSync(sizes);
  const largest = join(sizes, "icon_512x512@2x.png");
  const tile = ["-z", "824", "824", "--padToHeightWidth", "1024", "1024"];
  run("sips", ["-s", "format", "png", ...tile, icon, "--out", largest]);
  run("iconutil", ["-c", "icns", sizes, "-o", target]);
}

function run(program: string, args: string[]) {
  execFileSync(program, args, { stdio: "pipe", timeout: LIMIT_MS });
}

function swap(copy: string, bundle: string, replaced: string) {
  renameSync(bundle, replaced);
  try {
    renameSync(copy, bundle);
  } catch (error) {
    renameSync(replaced, bundle);
    throw error;
  }
}
