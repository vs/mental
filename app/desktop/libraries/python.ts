import { lstat } from "node:fs/promises";
import { basename, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  filePath,
  type Library,
  type Repository,
} from "../../host/contract.ts";
import { isInside } from "../access.ts";
import { asFailure, Failure } from "../failure.ts";
import { type Environment, environmentIn } from "./python-environment.ts";
import {
  normalized,
  type PythonProject,
  pythonProject,
  pythonRootOfOpenFile,
} from "./python-project.ts";
import {
  canonicalPath,
  filesIn,
  type InstalledCopy,
  type InstalledFile,
  jsonText,
  type LanguageLibraries,
  type LanguagePackages,
  LONGEST_PATH,
  namesIn,
  type PlacedCopy,
  type Problem,
  Reader,
  standing,
  Unlisted,
  unlessMissing,
} from "./reading.ts";

/** Gives the folder that a library was installed from, `null` for none. */
const directUrl = jsonText
  .pipe(
    z.object({
      url: z.string(),
      dir_info: z.object({ editable: z.boolean().default(false) }).optional(),
      subdirectory: z.string().default(""),
    }),
  )
  .transform(({ url, dir_info, subdirectory }, context) => {
    if (!dir_info) return { localPath: null, isInPlace: false };
    try {
      const localPath = resolve(fileURLToPath(url), subdirectory);
      return { localPath, isInPlace: dir_info.editable };
    } catch {
      context.addIssue("Expected the URL of a folder");
      return z.NEVER;
    }
  })
  .pipe(z.object({ localPath: filePath.nullable(), isInPlace: z.boolean() }));

/** Folders in the standard library's that hold compiled files or packages. */
const NOT_STANDARD = ["__pycache__", "site-packages"];

/** Python's folder for its standard library and `site-packages`. */
export const IN_LIBRARIES = /\/lib\/python3\.\d+t?\//;

/** How the folder that describes an installed package ends. */
const INFO = ".dist-info";

/** The longest part of a message that a repository's files write. */
const LONGEST_NAMES = 200;

interface InstalledFrom {
  /** `null` if it is from no folder, `undefined` if nothing readable says. */
  localPath: string | null | undefined;
  /** Whether its modules are in that folder, rather than copied from it. */
  isInPlace: boolean;
  /** The `direct_url.json` that can't be read. */
  broken: string | undefined;
}

interface Installed extends InstalledFrom {
  name: string;
  version: string;
  files: string[];
}

export async function pythonLibraries(
  folder: string,
  signal: AbortSignal,
): Promise<LanguageLibraries> {
  const reader = new Reader();
  const project = await pythonProject(folder, reader);
  const { root, environment } = project;
  const lockless = project.lacksLock ? [uvLocks(folder)] : [];
  if (!environment) {
    const why = await whyNone(join(root, ".venv"));
    return { found: [], problems: [why, ...lockless] };
  }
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
    problems: [
      ...(mended ? [mended, ...lockless] : []),
      ...unlisted.problems(),
    ],
  };
}

/**
 * What the repository's packages ask for, and which of it is in folders. What is
 * installed from a folder counts as asked for by the repository's own package.
 */
export async function pythonPackages({
  path: folder,
}: Repository): Promise<LanguagePackages> {
  const reader = new Reader();
  const { packages, locked, direct, localPaths, environment } =
    await pythonProject(folder, reader);
  const installed = environment
    ? (await infosIn(environment.sitePackages)).map((info) =>
        join(environment.sitePackages, info),
      )
    : [];
  const nameOf = (info: string) => normalized(nameIn(basename(info)));
  const used = new Set(
    locked ?? [...direct.map(normalized), ...installed.map(nameOf)],
  );
  const folders = new Map<string, string | null>(localPaths);
  const unread = new Map<string, Problem>();
  const fromFolders = new Set<string>();
  for (const info of installed) {
    const name = nameOf(info);
    const from = await installedFrom(info, reader).catch(asFailure);
    if (from instanceof Failure) unread.set(name, from);
    else if (from.broken !== undefined)
      unread.set(name, uvReinstalls(from.broken));
    else if (from.localPath !== undefined) {
      folders.set(name, from.localPath);
      if (from.localPath !== null) fromFolders.add(name);
    }
  }
  const placed = async (name: string) => ({
    name,
    path: await standingOrNull(folders.get(name)),
  });
  return {
    packages: await Promise.all(
      packages.map(async ({ name, path, needs }) => {
        const asked = needs.map(normalized);
        const all = path === folder ? [...asked, ...fromFolders] : asked;
        return {
          name: name === undefined ? null : normalized(name),
          path: await standing(path),
          needs: await Promise.all(all.map(placed)),
        };
      }),
    ),
    uses: await Promise.all(
      [...new Set([...used, ...fromFolders])].map(async (name) => ({
        ...(await placed(name)),
        askedPath: await standingOrNull(localPaths.get(name)),
      })),
    ),
    problems: [...unread].flatMap(([name, why]) =>
      used.has(name) ? [why] : [],
    ),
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
    [...installed.map(({ name }) => name), ...unlisted.names.map(nameIn)].map(
      normalized,
    ),
  );
  const absent = needed.filter((name) => !names.has(normalized(name)));
  if (absent.length > 0) {
    return {
      message: `${folder} asks for libraries that aren't installed: ${shortened(absent.join(", "))}. Run uv sync there.`,
      command: "uv sync",
    };
  }
  const broken = installed.find((each) => each.broken)?.broken;
  return broken === undefined ? undefined : uvReinstalls(broken);
}

function uvReinstalls(broken: string): Problem {
  return {
    message: `${broken} is broken. Run uv sync --reinstall to write it again.`,
    command: "uv sync --reinstall",
  };
}

function uvLocks(folder: string): Problem {
  return {
    message: `No uv.lock has ${folder}: there is none in it, and no uv workspace around it has locked it. Run uv lock there.`,
    command: "uv lock",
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
 * library's.
 */
export async function pythonLibraryFile(
  { path: repository, languages }: Repository,
  path: string,
): Promise<string | undefined> {
  const reader = new Reader();
  const isPython = languages.includes("python");
  const root = isPython
    ? await pythonRootOfOpenFile(repository, reader)
    : repository;
  let isWhole = false;
  for (const folder of new Set([repository, root])) {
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
    message: `${path} isn't in a repository of the workspace, and ${repository} has no working Python environment that lists it. Run uv sync there.`,
  });
}

/**
 * The environment's own text says what is listed, so a symbolic link leads no
 * further than the folder of the library or uv's cache of packages.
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
    (await infoOf(file, sitePackages, reader)) !== undefined;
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

/**
 * The folder that describes the package which has the file. It reads no further
 * than the `RECORD` of that one.
 */
async function infoOf(
  file: string,
  sitePackages: string,
  reader: Reader,
): Promise<string | undefined> {
  const infos = await infosIn(sitePackages);
  const described = infos.find((info) => file === `${info}/METADATA`);
  if (described !== undefined) return described;
  const refusals: Failure[] = [];
  for (const info of infos) {
    const path = join(sitePackages, info, "RECORD");
    const record = await reader.text(path).catch(asFailure);
    if (record instanceof Failure) refusals.push(record);
    else if (record && recordedFiles(record).includes(file)) return info;
  }
  if (refusals[0]) throw refusals[0];
  return undefined;
}

/** The installed package that has a file, `null` for any other file. */
export async function pythonCopy(
  { path: repository }: Repository,
  path: string,
): Promise<InstalledCopy | null> {
  const reader = new Reader();
  const { environment, localPaths } = await pythonProject(repository, reader);
  if (!environment || !isInside(environment.sitePackages, path)) return null;
  const { sitePackages } = environment;
  const file = relative(sitePackages, path);
  const info = await infoOf(file, sitePackages, reader);
  if (info === undefined) return null;
  return {
    name: normalized(nameIn(info)),
    version: versionIn(info),
    file,
    writtenPath: await writtenPathOf(
      join(sitePackages, info),
      localPaths,
      reader,
    ),
  };
}

async function writtenPathOf(
  info: string,
  localPaths: PythonProject["localPaths"],
  reader: Reader,
): Promise<string | null> {
  const { localPath } = await installedFrom(info, reader);
  const name = normalized(nameIn(basename(info)));
  return folderOf(name, localPath, localPaths) ?? null;
}

/** What the installer says goes before what the project's files say. */
const folderOf = (
  name: string,
  recorded: InstalledFrom["localPath"],
  localPaths: PythonProject["localPaths"],
) => (recorded === undefined ? localPaths.get(name) : recorded);

const standingOrNull = async (path: string | null | undefined) =>
  typeof path === "string" ? standing(path) : null;

/**
 * The first of these files that an installed package has as the wanted one.
 * Without an environment it throws how to make one.
 */
export async function pythonInstalled(
  { path: repository }: Repository,
  files: string[],
  isWanted: (copy: PlacedCopy) => boolean,
): Promise<InstalledFile[]> {
  const reader = new Reader();
  const { root, environment, localPaths } = await pythonProject(
    repository,
    reader,
  );
  if (!environment) {
    const { message, command } = await whyNone(join(root, ".venv"));
    throw new Failure({ category: "unavailable", message }, command);
  }
  const { sitePackages } = environment;
  for (const file of files) {
    const path = join(sitePackages, file);
    if (!(await canonicalPath(path))) continue;
    const info = await infoOf(file, sitePackages, reader);
    if (!info) continue;
    const name = normalized(nameIn(info));
    const folder = join(sitePackages, info);
    const localPath = await standingOrNull(
      await writtenPathOf(folder, localPaths, reader),
    );
    if (isWanted({ name, file, localPath })) {
      return [{ path, version: versionIn(info) }];
    }
  }
  return [];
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
    const local = await standingOrNull(folderOf(known, localPath, localPaths));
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

/** The `RECORD` of each installed package, by such as `requests-2.32.5`. */
export async function recordsIn(
  sitePackages: string,
): Promise<Map<string, string>> {
  const infos = await infosIn(sitePackages);
  return new Map(
    infos.map((info) => [
      basename(info, INFO),
      join(sitePackages, info, "RECORD"),
    ]),
  );
}

/**
 * The folders outside `site-packages` whose modules it has: those that a `.pth`
 * names, and the whole folder of a package that an import hook finds instead.
 */
export async function foldersInPlace(
  sitePackages: string,
  reader: Reader,
): Promise<string[]> {
  const inPathFiles = await canonicalFolders(
    await inPathFilesOf(sitePackages, reader),
  );
  const infos = await infosIn(sitePackages);
  const installed = await Promise.all(
    infos.map((info) => installedFrom(join(sitePackages, info), reader)),
  );
  const whole = await canonicalFolders(
    installed.flatMap(({ localPath, isInPlace }) =>
      typeof localPath === "string" && isInPlace ? [localPath] : [],
    ),
  );
  const unnamed = whole.filter(
    (folder) => !inPathFiles.some((each) => isInside(folder, each)),
  );
  return [...inPathFiles, ...unnamed].filter(
    (folder) => !isInside(sitePackages, folder),
  );
}

/** One that the app can't get to stands as it is written. */
async function canonicalFolders(paths: string[]): Promise<string[]> {
  const found = await Promise.all(
    paths.map((path) => canonicalPath(path).catch(() => path)),
  );
  return [...new Set(found.filter((path) => path !== undefined))];
}

/** Python runs the lines that start with `import`. */
async function inPathFilesOf(
  sitePackages: string,
  reader: Reader,
): Promise<string[]> {
  const names = await namesIn(sitePackages);
  const texts = await Promise.all(
    names
      .filter((name) => name.endsWith(".pth"))
      .map((name) => reader.text(join(sitePackages, name))),
  );
  return texts
    .flatMap((text = "") => text.split("\n"))
    .map((line) => line.trimEnd())
    .filter((line) => line !== "" && !/^(#|import[ \t])|\0/.test(line))
    .map((line) => resolve(sitePackages, line));
}

/** The package's name, then its version, in that of the folder describing it. */
function nameIn(info: string): string {
  return info.replace(/-.*/s, "");
}

const versionIn = (info: string) =>
  basename(info, INFO).slice(nameIn(info).length + 1);

async function installedFrom(
  info: string,
  reader: Reader,
): Promise<InstalledFrom> {
  const file = join(info, "direct_url.json");
  const url = directUrl.optional().safeParse(await reader.text(file));
  return {
    localPath: url.data?.localPath,
    isInPlace: url.data?.isInPlace ?? false,
    broken: url.success ? undefined : file,
  };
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
  return {
    name,
    version,
    files: [`${info}/METADATA`, ...recordedFiles(record)]
      .sort()
      .filter((file, index, files) => file !== files[index - 1]),
    ...(await installedFrom(folder, reader)),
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

/** Whether `filesIn` finds a file of the standard library. */
function isSource(file: string): boolean {
  return !file.split("/").some((name) => NOT_STANDARD.includes(name));
}
