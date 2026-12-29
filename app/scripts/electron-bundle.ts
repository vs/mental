import { execFileSync } from "node:child_process";
import {
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";

export const NAME = "Mental";
const LIMIT_MS = 60 * 1000;

export function brandBundle(bundle: string, icon: string) {
  const staging = mkdtempSync(join(dirname(bundle), "branding-"));
  const replaced = join(staging, "replaced.app");
  try {
    const copy = join(staging, "Electron.app");
    copyWhole(bundle, copy);
    const properties = join(copy, "Contents/Info.plist");
    for (const key of ["CFBundleName", "CFBundleDisplayName"]) {
      run("plutil", ["-replace", key, "-string", NAME, properties]);
    }
    drawIcon(icon, staging, join(copy, "Contents/Resources/electron.icns"));
    sign(copy);
    swap(copy, bundle, replaced);
  } finally {
    const isOnlyBundle = existsSync(replaced) && !existsSync(bundle);
    if (!isOnlyBundle) rmSync(staging, { recursive: true });
  }
}

/**
 * Copies the bundle to `copy`, as an app that macOS gives no place in the Dock
 * and doesn't bring to the front when it starts.
 */
export function copyWithoutDock(bundle: string, copy: string) {
  copyWhole(bundle, copy);
  const properties = join(copy, "Contents/Info.plist");
  for (const [key, type, value] of [
    ["LSUIElement", "-bool", "true"],
    ["CFBundleIdentifier", "-string", "dev.mentalvm.mental.test"],
  ] as const) {
    run("plutil", ["-replace", key, type, value, properties]);
  }
  sign(copy);
}

// A folder that is deleted while it is copied gives a part of its files and no
// error. Another install deletes the bundle only once its own is in its place.
function copyWhole(bundle: string, copy: string) {
  const { ino } = statSync(bundle);
  cpSync(bundle, copy, {
    recursive: true,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
  });
  if (statSync(bundle, { throwIfNoEntry: false })?.ino !== ino) {
    throw new Error("Another install changed Electron meanwhile");
  }
}

// Has no images of 16 and 32 pixels: macOS shrinks those onto a gray tile of its
// own, and scales the 128 one down without it.
export function drawIcon(icon: string, staging: string, target: string) {
  const images = join(staging, "icon.iconset");
  mkdirSync(images);
  for (const points of [128, 256, 512]) {
    for (const [scale, suffix] of [
      [1, ""],
      [2, "@2x"],
    ] as const) {
      const pixels = String(points * scale);
      const image = join(images, `icon_${points}x${points}${suffix}.png`);
      run("sips", [
        "-s",
        "format",
        "png",
        "-z",
        pixels,
        pixels,
        icon,
        "--out",
        image,
      ]);
    }
  }
  run("iconutil", ["-c", "icns", images, "-o", target]);
}

function sign(bundle: string) {
  run("codesign", ["--force", "--sign", "-", bundle]);
}

export function run(program: string, args: string[]) {
  execFileSync(program, args, { stdio: "pipe", timeout: LIMIT_MS });
}

/** Puts the copy in the bundle's place, or leaves the bundle as it was. */
export function swap(copy: string, bundle: string, replaced: string) {
  renameSync(bundle, replaced);
  try {
    renameSync(copy, bundle);
  } catch (error) {
    renameSync(replaced, bundle);
    throw error;
  }
}
