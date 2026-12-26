import type { BigIntStats } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { asFailure } from "../failure.ts";
import { packagesIn } from "../libraries/python.ts";
import {
  type PythonProject,
  pythonProject,
} from "../libraries/python-project.ts";
import { Reader, unlessMissing } from "../libraries/reading.ts";
import type { Inputs } from "./record.ts";

/** What `mentalc` reads beside the Python files, in the project and its root. */
const PROJECT_FILES = [
  "pyproject.toml",
  "uv.lock",
  ".python-version",
  "README.md",
];

/**
 * What a build started now would read. It is `null` if that can't be told, as
 * for a broken `pyproject.toml`.
 */
export async function inputsOf(
  folder: string,
  signal: AbortSignal,
): Promise<Inputs | null> {
  try {
    const project = await pythonProject(folder, new Reader());
    return await readInputs(project, signal);
  } catch (error) {
    signal.throwIfAborted();
    asFailure(error);
    return null;
  }
}

async function readInputs(
  { folder, root, environment }: PythonProject,
  signal: AbortSignal,
): Promise<Inputs> {
  const paths = new Set([
    ...[folder, root].flatMap((each) =>
      PROJECT_FILES.map((name) => join(each, name)),
    ),
    ...(await sourcesIn(folder, signal)),
  ]);
  const marked = await Promise.all(
    [...paths].map(async (path) => {
      const found = await unlessMissing(path, stat(path, { bigint: true }));
      return found ? [[path, markOf(found)] as const] : [];
    }),
  );
  return {
    files: Object.fromEntries(marked.flat()),
    packages: environment ? await packagesIn(environment.sitePackages) : [],
  };
}

const markOf = ({ size, mtimeNs }: BigIntStats) => `${size} ${mtimeNs}`;

/** Leaves out what `mentalc` does, and nothing that only Git ignores. */
async function sourcesIn(
  folder: string,
  signal: AbortSignal,
): Promise<string[]> {
  signal.throwIfAborted();
  const read = readdir(folder, { withFileTypes: true });
  const entries = (await unlessMissing(folder, read)) ?? [];
  const found = await Promise.all(
    entries
      .filter(({ name }) => !name.startsWith(".") && name !== "__pycache__")
      .map(async (entry) => {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) return sourcesIn(path, signal);
        const isRead =
          entry.name.endsWith(".py") || entry.name === "pyproject.toml";
        return isRead ? [path] : [];
      }),
  );
  return found.flat();
}
