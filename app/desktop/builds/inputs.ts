import { readdir, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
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

/** Twenty thousand at once held the whole app up for 0.1 s when measured. */
const READ_AT_ONCE = 500;

/** `mentalc` leaves out these folders and files, and none that Git ignores. */
const isLeftOut = (name: string) =>
  name.startsWith(".") || name === "__pycache__";

/** A `.pyi` tells `mentalc` what a name in the module beside it is. */
const isSource = (name: string) =>
  name === "pyproject.toml" || /\.pyi?$/.test(name);

/** What often changes and is neither a source nor a folder, by its name. */
const NO_SOURCE =
  /\.(csv|db|html|jpe?g|jsonl?|lock|log|md|parquet|pdf|png|sqlite3?|tmp|txt|xml|ya?ml)(-\w+)?$/i;

export interface FoundInputs {
  /** `null` if they can't be told, as for a broken `pyproject.toml`. */
  inputs: Inputs | null;
  /** They are all in these folders. */
  folders: string[];
}

/** What a build started now would read. */
export async function inputsOf(
  folder: string,
  signal: AbortSignal,
): Promise<FoundInputs> {
  try {
    return await readInputs(folder, signal);
  } catch (error) {
    signal.throwIfAborted();
    asFailure(error);
    return { inputs: null, folders: [folder] };
  }
}

/** Whether a change of `path`, or below it, can alter what is in `folders`. */
export function canChangeInputs(path: string, folders: string[]): boolean {
  return folders.some(
    (folder) =>
      isInside(path, folder) ||
      (isInside(folder, path) && canHoldInputs(relative(folder, path))),
  );
}

function canHoldInputs(path: string): boolean {
  const isOfProject = (each: string) =>
    each.toLowerCase() === path.toLowerCase();
  if (PROJECT_FILES.some(isOfProject)) return true;
  const parts = path.split("/");
  if (parts[0] === ".venv") return !parts.includes("__pycache__");
  return !parts.some(isLeftOut) && !NO_SOURCE.test(basename(path));
}

async function readInputs(
  folder: string,
  signal: AbortSignal,
): Promise<FoundInputs> {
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
  const nameOf = (path: string) => {
    // Most files are here, and `relative` is slow for thousands of them.
    if (path.startsWith(`${folder}/`)) return path.slice(folder.length + 1);
    return isInside(root, path) ? relative(folder, path) : path;
  };
  const files = await marksOf([...paths].map((path) => [nameOf(path), path]));
  const packages = sitePackages ? await recordsIn(sitePackages) : [];
  const inputs = {
    files: Object.fromEntries(files.filter(([, mark]) => mark !== "")),
    packages: Object.fromEntries(await marksOf([...packages])),
  };
  return { inputs, folders: [...new Set([folder, root, ...inPlace])] };
}

/** Whether the files of `project` include those of `folder`. */
function isWalked(project: string, folder: string): boolean {
  return (
    isInside(project, folder) &&
    !relative(project, folder).split("/").some(isLeftOut)
  );
}

/** The size and time of the file at each path, or `""` if there is none. */
async function marksOf(paths: [key: string, path: string][]) {
  const marks: [key: string, mark: string][] = [];
  for (let next = 0; next < paths.length; next += READ_AT_ONCE) {
    const some = paths.slice(next, next + READ_AT_ONCE);
    marks.push(...(await Promise.all(some.map(markOf))));
  }
  return marks;
}

async function markOf([key, path]: [key: string, path: string]) {
  const found = await unlessMissing(path, stat(path, { bigint: true }));
  const mark = found ? `${found.size} ${found.mtimeNs}` : "";
  return [key, mark] satisfies [string, string];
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
