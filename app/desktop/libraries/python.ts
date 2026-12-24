import { lstat, realpath } from "node:fs/promises";
import {
  basename,
  dirname,
  join,
  normalize,
  relative,
  resolve,
} from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { Library, Repository } from "../../host/contract.ts";
import { isInside } from "../access.ts";
import { asFailure, Failure } from "../failure.ts";
import { type Environment, environmentIn } from "./python-environment.ts";
import { type PythonProject, pythonProject } from "./python-project.ts";
import {
  canonicalPath,
  filesIn,
  jsonText,
  type LanguageLibraries,
  LONGEST_PATH,
  namesIn,
  type Problem,
  Reader,
  Unlisted,
  unlessMissing,
} from "./reading.ts";

/** Gives the folder that a library was installed from, if it was from one. */
const directUrl = jsonText
  .pipe(
    z.object({
      url: z.string(),
      dir_info: z.object({}).optional(),
      subdirectory: z.string().default(""),
    }),
  )
  .transform(({ url, dir_info, subdirectory }, context) => {
    if (!dir_info) return undefined;
    try {
      return resolve(fileURLToPath(url), subdirectory);
    } catch {
      context.addIssue("Expected the URL of a folder");
      return z.NEVER;
    }
  });

/** Folders in the standard library's that hold compiled files or packages. */
const NOT_STANDARD = ["__pycache__", "site-packages"];

/** Python's folder for its standard library and `site-packages`. */
const IN_LIBRARIES = /\/lib\/python3\.\d+t?\//;

/** How the folder that describes an installed package ends. */
const INFO = ".dist-info";

/** The longest part of a message that a repository's files write. */
const LONGEST_NAMES = 200;

interface Installed {
  name: string;
  version: string;
  files: string[];
  localPath: string | undefined;
  /** The `direct_url.json` that can't be read. */
  broken: string | undefined;
}

export async function pythonLibraries(
  folder: string,
  signal: AbortSignal,
): Promise<LanguageLibraries> {
  const reader = new Reader();
  const project = await pythonProject(folder, reader);
  const { root, environment } = project;
  const venv = join(root, ".venv");
  if (!environment) return { found: [], problems: [await whyNone(venv)] };
  const { sitePackages, version, standardLibrary } = environment;
  const unlisted = new Unlisted();
  const installed = await installedIn(sitePackages, reader, unlisted);
  const found = await listed(installed, project, sitePackages);
  if (standardLibrary) {
    const files = await unlisted.unlessFailed(`Python ${version}`, () =>
      filesIn(standardLibrary, NOT_STANDARD, signal),
    );
    if (files) {
      found.push({
        name: "Python",
        version,
        direct: false,
        standard: true,
        root: standardLibrary,
        files,
        localPath: null,
      });
    }
  }
  const mended = uvMends(installed, unlisted, project);
  return {
    found,
    problems: [...(mended ? [mended] : []), ...unlisted.problems()],
  };
}

async function whyNone(venv: string): Promise<Problem> {
  if (!(await unlessMissing(venv, lstat(venv)))) {
    return {
      message: `There is no Python environment at ${venv}. Run uv sync to make it.`,
      command: "uv sync",
    };
  }
  const names = await namesIn(join(venv, "lib"));
  if (names.some((name) => name.startsWith("pypy"))) {
    return {
      message: `The app lists the libraries of CPython environments only, and ${venv} is one of PyPy.`,
      command: null,
    };
  }
  return {
    message: `The Python environment at ${venv} is broken. Move it away, then run uv sync.`,
    command: "uv sync",
  };
}

/** What is wrong with the environment as a whole, and that uv would mend. */
function uvMends(
  installed: Installed[],
  unlisted: Unlisted,
  { folder, root, needed, environment }: PythonProject,
): Problem | undefined {
  if (!environment?.standardLibrary) {
    return {
      message: `The Python that made ${join(root, ".venv")} is gone, so its standard library isn't listed. Run uv sync.`,
      command: "uv sync",
    };
  }
  const names = new Set(
    [
      ...installed.map(({ name }) => name),
      ...unlisted.names.map((info) => info.replace(/-.*/s, "")),
    ].map(normalized),
  );
  const absent = needed.filter((name) => !names.has(normalized(name)));
  if (absent.length > 0) {
    return {
      message: `${folder} asks for libraries that aren't installed: ${shortened(absent.join(", "))}. Run uv sync there.`,
      command: "uv sync",
    };
  }
  const broken = installed.find((each) => each.broken)?.broken;
  if (broken === undefined) return undefined;
  return {
    message: `${broken} is broken. Run uv sync --reinstall to write it again.`,
    command: "uv sync --reinstall",
  };
}

function shortened(names: string): string {
  return names.length > LONGEST_NAMES
    ? `${names.slice(0, LONGEST_NAMES)}…`
    : names;
}

/**
 * The canonical path of a file that a library of the repository has, or of one
 * that is gone from its environment; `undefined` for a path that can't be a
 * library's. It asks no more than which `uv.lock` there is and the environment,
 * so an open file stays while `uv.lock` is written.
 */
export async function pythonLibraryFile(
  { path: repository, languages }: Repository,
  path: string,
): Promise<string | undefined> {
  const reader = new Reader();
  const isPython = languages.includes("python");
  const around = isPython ? await lockedAround(repository) : undefined;
  let isWhole = false;
  for (const folder of around ? [repository, around] : [repository]) {
    const venv = join(folder, ".venv");
    const environment = await environmentIn(venv, repository, reader);
    if (!environment) continue;
    const file = await fileIn(environment, path, reader);
    if (file !== undefined) return file;
    isWhole ||= environment.standardLibrary !== undefined;
  }
  if (!isPython || !IN_LIBRARIES.test(path)) return undefined;
  if (isWhole) {
    throw new Failure({
      category: "not-found",
      message: `${path} isn't a file that the libraries of ${repository} have now. Open the one you need from the list of them.`,
    });
  }
  throw new Failure({
    category: "unavailable",
    message: `${path} isn't in a linked repository, and ${repository} has no working Python environment that lists it. Run uv sync there.`,
  });
}

/**
 * The nearest folder around the repository that has a `uv.lock`: the root, if
 * the repository is a member of a uv workspace, since uv looks no further.
 */
async function lockedAround(folder: string): Promise<string | undefined> {
  const around = dirname(folder);
  if (around === folder) return undefined;
  const lock = join(around, "uv.lock");
  const found = await unlessMissing(lock, lstat(lock));
  return found ? around : lockedAround(around);
}

/**
 * The environment's own text says what is listed, so a link leads no further
 * than the folder of the library or uv's cache of packages.
 */
async function fileIn(
  { folder, sitePackages, standardLibrary }: Environment,
  path: string,
  reader: Reader,
): Promise<string | undefined> {
  const inStandard = standardLibrary && isInside(standardLibrary, path);
  const inPackages = isInside(sitePackages, path);
  if (!inStandard && !inPackages && !isInside(folder, path)) return undefined;
  const canonical = await canonicalPath(path);
  if (canonical === undefined) return path;
  if (inStandard) {
    return isSource(relative(standardLibrary, path)) ? path : undefined;
  }
  const file = relative(sitePackages, path);
  const isAllowed =
    (isInside(sitePackages, canonical) || isInCache(canonical, file)) &&
    (await isRecorded(file, sitePackages, reader));
  return isAllowed ? canonical : undefined;
}

/** uv can link each file of a library to its own copy in `archive-v0/<id>`. */
function isInCache(path: string, file: string): boolean {
  const end = `/${file}`;
  return (
    path.endsWith(end) &&
    /\/archive-v\d+\/[^/]+$/.test(path.slice(0, -end.length))
  );
}

/** Reads no further than the `RECORD` of the package that has the file. */
async function isRecorded(
  file: string,
  sitePackages: string,
  reader: Reader,
): Promise<boolean> {
  const infos = await infosIn(sitePackages);
  if (infos.some((info) => file === `${info}/METADATA`)) return true;
  const refusals: Failure[] = [];
  for (const info of infos) {
    const path = join(sitePackages, info, "RECORD");
    const record = await reader.text(path).catch(asFailure);
    if (record instanceof Failure) refusals.push(record);
    else if (record && recordedFiles(record).includes(file)) return true;
  }
  if (refusals[0]) throw refusals[0];
  return false;
}

/** As PyPI compares names. */
export function normalized(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, "-");
}

async function listed(
  installed: Installed[],
  { folder, direct, localPaths }: PythonProject,
  root: string,
): Promise<Library[]> {
  const asked = new Set(direct.map(normalized));
  const byKey = new Map<string, Library>();
  for (const { name, version, files, localPath } of installed) {
    const known = normalized(name);
    const local = await standing(localPath ?? localPaths.get(known));
    if (local === folder) continue;
    byKey.set(`${known} ${version}`, {
      name,
      version,
      direct: asked.has(known),
      standard: false,
      root,
      files,
      localPath: local,
    });
  }
  return [...byKey.values()];
}

async function installedIn(
  sitePackages: string,
  reader: Reader,
  unlisted: Unlisted,
): Promise<Installed[]> {
  const installed: Installed[] = [];
  for (const info of await infosIn(sitePackages)) {
    const each = await unlisted.unlessFailed(basename(info, INFO), () =>
      installedAt(sitePackages, info, reader),
    );
    if (each) installed.push(each);
  }
  return installed;
}

async function infosIn(sitePackages: string): Promise<string[]> {
  const names = await namesIn(sitePackages);
  return names.filter((name) => name.endsWith(INFO)).sort();
}

/** A folder whose METADATA names no package is what an uninstall left. */
async function installedAt(
  sitePackages: string,
  info: string,
  reader: Reader,
): Promise<Installed | undefined> {
  const folder = join(sitePackages, info);
  const metadata = (await reader.text(join(folder, "METADATA"))) ?? "";
  const name = header(metadata, "Name");
  const version = header(metadata, "Version");
  if (!/^[\w.-]+$/.test(name) || !/^[^\s/]+$/.test(version)) return undefined;
  const record = (await reader.text(join(folder, "RECORD"))) ?? "";
  const urlFile = join(folder, "direct_url.json");
  const url = directUrl.optional().safeParse(await reader.text(urlFile));
  return {
    name,
    version,
    files: [`${info}/METADATA`, ...recordedFiles(record)]
      .sort()
      .filter((file, index, files) => file !== files[index - 1]),
    localPath: url.data,
    broken: url.success ? undefined : urlFile,
  };
}

function header(metadata: string, name: string): string {
  const start = `${name}:`;
  for (const line of metadata.split("\n")) {
    if (line.trim() === "") break;
    if (line.startsWith(start)) return line.slice(start.length).trim();
  }
  return "";
}

/** The scripts of a library are listed too, as `../../../bin/tool`. */
function recordedFiles(record: string): string[] {
  return record
    .split("\n")
    .map(firstField)
    .filter((path) => path.length <= LONGEST_PATH)
    .map(normalize)
    .filter(
      (path) => !/^(\/|\.$|\.\.\/|\.\.$)|\/$/.test(path) && !isCompiled(path),
    );
}

function firstField(line: string): string {
  return line.startsWith('"')
    ? line.slice(1, line.lastIndexOf('"')).replaceAll('""', '"')
    : line.replace(/[,\r].*/s, "");
}

function isCompiled(path: string): boolean {
  return path.split("/").includes("__pycache__");
}

/** The path without links. One that leads nowhere stands as it is written. */
async function standing(path: string | undefined): Promise<string | null> {
  if (path === undefined) return null;
  return realpath(path).catch(() => path);
}

/** Whether `filesIn` finds a file of the standard library. */
function isSource(file: string): boolean {
  return !file.split("/").some((name) => NOT_STANDARD.includes(name));
}
