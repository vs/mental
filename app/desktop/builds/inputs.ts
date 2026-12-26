import { readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { isInside } from "../access.ts";
import { asFailure } from "../failure.ts";
import { foldersInPlace, recordsIn } from "../libraries/python.ts";
import { pythonProject } from "../libraries/python-project.ts";
import { Reader, unlessMissing } from "../libraries/reading.ts";
import type { Inputs } from "./record.ts";

/** What `mentalc` reads beside the Python files, in the project and its root. */
const PROJECT_FILES = [
  "pyproject.toml",
  "uv.lock",
  ".python-version",
  "README.md",
  ".venv/pyvenv.cfg",
];

/** `mentalc` leaves out these folders and files, and none that Git ignores. */
const isLeftOut = (name: string) =>
  name.startsWith(".") || name === "__pycache__";

/** A `.pyi` tells `mentalc` what a name in the module beside it is. */
const isSource = (name: string) =>
  name === "pyproject.toml" || /\.pyi?$/.test(name);

/**
 * What a build started now would read. It is `null` if that can't be told, as
 * for a broken `pyproject.toml`.
 */
export async function inputsOf(
  folder: string,
  signal: AbortSignal,
): Promise<Inputs | null> {
  try {
    return await readInputs(folder, signal);
  } catch (error) {
    signal.throwIfAborted();
    asFailure(error);
    return null;
  }
}

async function readInputs(
  folder: string,
  signal: AbortSignal,
): Promise<Inputs> {
  const reader = new Reader();
  const { root, environment } = await pythonProject(folder, reader);
  const sitePackages = environment?.sitePackages;
  const inPlace = sitePackages
    ? await foldersInPlace(sitePackages, reader)
    : [];
  const elsewhere = inPlace.filter((each) => !isWalked(folder, each));
  const sources = await Promise.all(
    [folder, ...elsewhere].map((each) => sourcesIn(each, signal)),
  );
  const paths = new Set([
    ...[folder, root].flatMap((each) =>
      PROJECT_FILES.map((name) => join(each, name)),
    ),
    ...sources.flat(),
  ]);
  const files = await marksOf(
    [...paths].map((path) => [
      isInside(root, path) ? relative(folder, path) : path,
      path,
    ]),
  );
  const packages = sitePackages ? await recordsIn(sitePackages) : [];
  return {
    files: Object.fromEntries(files.filter(([, mark]) => mark !== "")),
    packages: Object.fromEntries(await marksOf([...packages])),
  };
}

/** Whether the files of `project` include those of `folder`. */
function isWalked(project: string, folder: string): boolean {
  return (
    isInside(project, folder) &&
    !relative(project, folder).split("/").some(isLeftOut)
  );
}

/** The size and time of the file at each path, or `""` if there is none. */
function marksOf(paths: [key: string, path: string][]) {
  return Promise.all(
    paths.map(async ([key, path]) => {
      const found = await unlessMissing(path, stat(path, { bigint: true }));
      return [key, found ? `${found.size} ${found.mtimeNs}` : ""] as const;
    }),
  );
}

async function sourcesIn(
  folder: string,
  signal: AbortSignal,
): Promise<string[]> {
  signal.throwIfAborted();
  const read = readdir(folder, { withFileTypes: true });
  const entries = (await unlessMissing(folder, read)) ?? [];
  const found = await Promise.all(
    entries
      .filter(({ name }) => !isLeftOut(name))
      .map(async (entry) => {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) return sourcesIn(path, signal);
        return isSource(entry.name) ? [path] : [];
      }),
  );
  return found.flat();
}
