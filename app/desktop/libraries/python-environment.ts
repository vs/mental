import { lstat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { isInside } from "../access.ts";
import {
  canonicalPath,
  LONGEST_PATH,
  namesIn,
  type Reader,
  unlessMissing,
} from "./reading.ts";

export interface Environment {
  /** `.venv`, without links, as the paths below are. */
  folder: string;
  sitePackages: string;
  /** The interpreter's, such as `3.13.7`. */
  version: string;
  /** `undefined` when the interpreter that made the environment is gone. */
  standardLibrary: string | undefined;
}

/** Gives `undefined` when `.venv` is missing or broken. */
export async function environmentIn(
  venv: string,
  repository: string,
  reader: Reader,
): Promise<Environment | undefined> {
  const folder = await canonicalPath(venv);
  if (folder === undefined) return undefined;
  const config = await reader.text(join(folder, "pyvenv.cfg"));
  const python = (await namesIn(join(folder, "lib")))
    .filter((name) => /^python3\.\d+t?$/.test(name))
    .sort((one, other) => one.localeCompare(other, "en", { numeric: true }))
    .at(-1);
  if (config === undefined || python === undefined) return undefined;
  const sitePackages = await libraryFolder(
    join(folder, "lib", python, "site-packages"),
    repository,
  );
  if (sitePackages === undefined) return undefined;
  const program = await programIn(setting(config, "home"), python);
  const lib = program && join(dirname(program), "../lib", python);
  const standardLibrary = lib && (await libraryFolder(lib, repository));
  const isWhole = standardLibrary && (await isFile(standardLibrary, "os.py"));
  return {
    folder,
    sitePackages,
    version:
      (program && (await headerVersion(program, python, reader))) ??
      /^\d+\.\d+\.\d+((a|b|rc)\d+)?/.exec(
        setting(config, "version_info|version"),
      )?.[0] ??
      python.slice("python".length),
    standardLibrary: isWhole ? standardLibrary : undefined,
  };
}

/** Links can lead anywhere: a folder around the repository isn't a library's. */
async function libraryFolder(
  path: string,
  repository: string,
): Promise<string | undefined> {
  const folder = await canonicalPath(path);
  return folder && !isInside(folder, repository) ? folder : undefined;
}

async function isFile(folder: string, name: string): Promise<boolean> {
  const path = join(folder, name);
  return (await unlessMissing(path, lstat(path)))?.isFile() ?? false;
}

function setting(config: string, names: string): string {
  const start = new RegExp(`^\\s*(${names})\\s*=`, "i");
  const line = config.split("\n").find((each) => start.test(each)) ?? "";
  return line.slice(line.indexOf("=") + 1).trim();
}

/**
 * The interpreter, without links: Homebrew's `home` holds a link to it, and
 * beside that a `lib` without the standard library.
 */
async function programIn(
  home: string,
  python: string,
): Promise<string | undefined> {
  const path = join(home, python);
  const canBe = isAbsolute(home) && !home.includes("\0");
  return canBe && path.length <= LONGEST_PATH ? canonicalPath(path) : undefined;
}

/**
 * The version in the interpreter's own C header. `pyvenv.cfg` keeps the one it
 * was made with, though an update replaces the interpreter below it, and uv can
 * write it without the last number.
 */
async function headerVersion(
  program: string,
  python: string,
  reader: Reader,
): Promise<string | undefined> {
  const include = join(dirname(program), "../include", python);
  const header = await reader.text(join(include, "patchlevel.h"));
  return /^#define PY_VERSION\s+"([\w.+]{1,40})"/m.exec(header ?? "")?.[1];
}
