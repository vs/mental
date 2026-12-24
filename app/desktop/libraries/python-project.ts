import { dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { canonicalPath, namesIn, type Reader } from "./reading.ts";

const requirements = z.array(z.string()).default([]);

const pyprojectFile = z.object({
  project: z
    .object({
      dependencies: requirements,
      "optional-dependencies": z
        .record(z.string(), z.array(z.string()))
        .default({}),
    })
    .optional(),
  /** A group's tables include another group. */
  "dependency-groups": z
    .record(z.string(), z.array(z.union([z.string(), z.object({})])))
    .default({}),
  tool: z
    .object({
      uv: z
        .object({
          workspace: z.object({}).optional(),
          "dev-dependencies": requirements,
        })
        .optional(),
    })
    .optional(),
});

const named = z.array(z.object({ name: z.string() }));

const lockFile = z.object({
  version: z.literal(
    1,
    "Expected format version 1: update the app, or lock with a uv that writes version 1",
  ),
  package: z
    .array(
      z.object({
        name: z.string(),
        source: z.object({
          editable: z.string().optional(),
          directory: z.string().optional(),
          virtual: z.string().optional(),
        }),
        dependencies: named.default([]),
        "optional-dependencies": z.record(z.string(), named).default({}),
        "dev-dependencies": z.record(z.string(), named).default({}),
      }),
    )
    .default([]),
});

type Pyproject = z.infer<typeof pyprojectFile>;
type Lock = z.infer<typeof lockFile>;
type Locked = Lock["package"][number];

/** A Python repository, as uv sees it. */
export interface PythonProject {
  folder: string;
  /** Holds `uv.lock` and `.venv`: the uv workspace's root, or the folder. */
  root: string;
  /** The names of the libraries the repository itself asks for. */
  direct: string[];
  /** Folders that `uv.lock` names as the source of a library, by its name. */
  localPaths: ReadonlyMap<string, string>;
  /** `undefined` when `.venv` is missing or broken. */
  environment: Environment | undefined;
}

interface Environment {
  sitePackages: string;
  /** Such as `3.13`. */
  version: string;
  /** `undefined` when the interpreter that made the environment is gone. */
  standardLibrary: string | undefined;
}

export async function pythonProject(
  folder: string,
  reader: Reader,
): Promise<PythonProject> {
  const pyproject = await readPyproject(folder, reader);
  const { root, lock } = await rootOf(folder, pyproject, reader);
  const own = lock && lockedAt(folder, root, lock);
  return {
    folder,
    root,
    direct: own ? lockedNames(own) : declaredNames(pyproject),
    localPaths: new Map(
      lock?.package.flatMap((each) => {
        const local = localFolder(each, root);
        return local === undefined ? [] : [[each.name, local]];
      }),
    ),
    environment: await environmentIn(join(root, ".venv"), reader),
  };
}

/**
 * The nearest folder that has a uv workspace, if its `uv.lock` has the folder
 * as a member. uv locks every member, so the members' patterns aren't needed.
 */
async function rootOf(
  folder: string,
  pyproject: Pyproject | undefined,
  reader: Reader,
) {
  const lockIn = (root: string) => reader.toml(join(root, "uv.lock"), lockFile);
  const alone = async () => ({ root: folder, lock: await lockIn(folder) });
  let root = folder;
  let around = pyproject;
  while (!around?.tool?.uv?.workspace) {
    if (root === dirname(root)) return alone();
    root = dirname(root);
    around = await readPyproject(root, reader);
  }
  const lock = await lockIn(root);
  return lock && lockedAt(folder, root, lock) ? { root, lock } : alone();
}

function readPyproject(
  folder: string,
  reader: Reader,
): Promise<Pyproject | undefined> {
  return reader.toml(join(folder, "pyproject.toml"), pyprojectFile);
}

function lockedAt(folder: string, root: string, lock: Lock) {
  return lock.package.find((each) => localFolder(each, root) === folder);
}

function localFolder({ source }: Locked, root: string): string | undefined {
  const written = source.editable ?? source.directory ?? source.virtual;
  return written === undefined ? undefined : resolve(root, written);
}

function lockedNames(own: Locked): string[] {
  return [
    own.dependencies,
    ...Object.values(own["optional-dependencies"]),
    ...Object.values(own["dev-dependencies"]),
  ]
    .flat()
    .map(({ name }) => name);
}

function declaredNames(file: Pyproject | undefined): string[] {
  return [
    file?.project?.dependencies ?? [],
    ...Object.values(file?.project?.["optional-dependencies"] ?? {}),
    ...Object.values(file?.["dependency-groups"] ?? {}),
    file?.tool?.uv?.["dev-dependencies"] ?? [],
  ]
    .flat()
    .filter((each) => typeof each === "string")
    .map(requiredName);
}

function requiredName(written: string): string {
  return written.trim().replace(/[^\w.-].*/s, "");
}

async function environmentIn(
  venv: string,
  reader: Reader,
): Promise<Environment | undefined> {
  const config = await reader.text(join(venv, "pyvenv.cfg"));
  const python = (await namesIn(join(venv, "lib")))
    .filter((name) => /^python3\.\d+t?$/.test(name))
    .sort((one, other) => one.localeCompare(other, "en", { numeric: true }))
    .at(-1);
  if (config === undefined || python === undefined) return undefined;
  const sitePackages = await canonicalPath(
    join(venv, "lib", python, "site-packages"),
  );
  if (sitePackages === undefined) return undefined;
  return {
    sitePackages,
    version: python.slice("python".length),
    standardLibrary: await standardLibraryOf(homeIn(config), python),
  };
}

function homeIn(config: string): string {
  const line = config.split("\n").find((each) => /^\s*home\s*=/i.test(each));
  return line ? line.slice(line.indexOf("=") + 1).trim() : "";
}

/**
 * The folder an interpreter runs from. Homebrew's `home` holds a link to the
 * interpreter, and a `lib` beside it without the standard library.
 */
async function standardLibraryOf(
  home: string,
  python: string,
): Promise<string | undefined> {
  if (!isAbsolute(home)) return undefined;
  const program = await canonicalPath(join(home, python));
  if (program === undefined) return undefined;
  const folder = await canonicalPath(join(dirname(program), "../lib", python));
  if (folder === undefined) return undefined;
  const names = await namesIn(folder);
  return names.includes("os.py") ? folder : undefined;
}
