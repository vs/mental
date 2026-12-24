import { readdir, realpath } from "node:fs/promises";
import { join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { Libraries, Library } from "../../host/contract.ts";
import { type PythonProject, pythonProject } from "./python-project.ts";
import { namesIn, readData, readText, unlessMissing } from "./reading.ts";

/** Each has a few files to read, and an app can't hold many open at once. */
const PACKAGES_AT_ONCE = 50;

/** Gives the folder that a library was installed from, if it was from one. */
const directUrl = z
  .object({
    url: z.string(),
    dir_info: z.object({}).optional(),
    subdirectory: z.string().default(""),
  })
  .transform(({ url, dir_info, subdirectory }, context) => {
    if (!dir_info) return undefined;
    try {
      return resolve(fileURLToPath(url), subdirectory);
    } catch (error) {
      context.addIssue(String(error));
      return z.NEVER;
    }
  });

/** Folders in the standard library's that hold compiled files or packages. */
const NOT_STANDARD = ["__pycache__", "site-packages"];

interface Installed {
  name: string;
  version: string;
  files: string[];
  localPath: string | undefined;
}

export async function pythonLibraries(folder: string): Promise<Libraries> {
  const project = await pythonProject(folder);
  const { root, environment } = project;
  const venv = join(root, ".venv");
  if (!environment) {
    return {
      found: [],
      problem: {
        message: `There is no working Python environment at ${venv}, so the libraries can't be listed. Move away what is there, if anything, and run uv sync in ${folder}.`,
        command: "uv sync",
      },
    };
  }
  const { sitePackages, version, standardLibrary } = environment;
  const found = await listed(
    await installedIn(sitePackages),
    project,
    sitePackages,
  );
  if (!standardLibrary) {
    return {
      found,
      problem: {
        message: `The Python that made ${venv} is gone or has no standard library, so that isn't listed. Run uv sync in ${folder}.`,
        command: "uv sync",
      },
    };
  }
  found.push({
    name: "Python",
    version,
    direct: false,
    standard: true,
    root: standardLibrary,
    files: (await sourcesIn(standardLibrary)).sort(),
    localPath: null,
  });
  return { found, problem: null };
}

/** As PyPI compares names. */
function normalized(name: string): string {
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
  return [...byKey]
    .sort(([one], [other]) => (one < other ? -1 : 1))
    .map(([, library]) => library);
}

async function installedIn(sitePackages: string): Promise<Installed[]> {
  const infos = (await namesIn(sitePackages))
    .filter((name) => name.endsWith(".dist-info"))
    .sort();
  const installed: (Installed | undefined)[] = [];
  for (let start = 0; start < infos.length; start += PACKAGES_AT_ONCE) {
    const group = infos.slice(start, start + PACKAGES_AT_ONCE);
    installed.push(
      ...(await Promise.all(
        group.map((info) => installedAt(sitePackages, info)),
      )),
    );
  }
  return installed.filter((each) => each !== undefined);
}

/** A folder whose METADATA names no package is what an uninstall left. */
async function installedAt(
  sitePackages: string,
  info: string,
): Promise<Installed | undefined> {
  const folder = join(sitePackages, info);
  const [metadata = "", record = "", localPath] = await Promise.all([
    readText(join(folder, "METADATA")),
    readText(join(folder, "RECORD")),
    readData({
      path: join(folder, "direct_url.json"),
      parse: JSON.parse,
      schema: directUrl,
      fix: "Run uv sync --reinstall to write it again.",
    }),
  ]);
  const name = header(metadata, "Name");
  const version = header(metadata, "Version");
  if (!/^[\w.-]+$/.test(name) || !/^[^\s/]+$/.test(version)) return undefined;
  const files = new Set([`${info}/METADATA`, ...recordedFiles(record)]);
  return { name, version, files: [...files].sort(), localPath };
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
    .map((line) => normalize(firstField(line)))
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

/** Links aren't followed, so nothing outside the folder is found. */
async function sourcesIn(folder: string): Promise<string[]> {
  const read = readdir(folder, { withFileTypes: true });
  const entries = (await unlessMissing(folder, read)) ?? [];
  const files = await Promise.all(
    entries.map(async (entry) => {
      const { name } = entry;
      if (entry.isFile()) return [name];
      if (!entry.isDirectory() || NOT_STANDARD.includes(name)) return [];
      const below = await sourcesIn(join(folder, name));
      return below.map((file) => join(name, file));
    }),
  );
  return files.flat();
}
