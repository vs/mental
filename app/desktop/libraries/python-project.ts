import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { type Environment, environmentIn } from "./python-environment.ts";
import type { Reader } from "./reading.ts";

const requirements = z.array(z.string()).default([]);

const pyprojectFile = z.object({
  project: z
    .object({
      name: z.string().optional(),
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

interface PythonPackage {
  name: string | undefined;
  path: string;
  needs: string[];
}

/** A Python repository, as uv sees it. */
export interface PythonProject {
  folder: string;
  /** Holds `uv.lock` and `.venv`: the uv workspace's root, or the folder. */
  root: string;
  /** The names of the libraries the repository needs on every computer. */
  needed: string[];
  /** The names of all the libraries the repository itself asks for. */
  direct: string[];
  /** The repository's own package, and those that `uv.lock` has in folders. */
  packages: PythonPackage[];
  /** Folders that `uv.lock` names as the source of a library, by its name. */
  localPaths: ReadonlyMap<string, string>;
  /** `undefined` when `.venv` is missing or broken. */
  environment: Environment | undefined;
}

export async function pythonProject(
  folder: string,
  reader: Reader,
): Promise<PythonProject> {
  const pyproject = await readPyproject(folder, reader);
  const { root, lock } = await rootOf(folder, pyproject, reader);
  const locked = (lock?.package ?? []).flatMap((each) => {
    const path = localFolder(each, root);
    if (path === undefined) return [];
    return [{ name: each.name, path, needs: lockedNames(each) }];
  });
  const own = locked.find(({ path }) => path === folder) ?? {
    name: pyproject?.project?.name,
    path: folder,
    needs: declaredNames(pyproject),
  };
  return {
    folder,
    root,
    needed: neededNames(pyproject),
    direct: own.needs,
    packages: [own, ...locked.filter((each) => each !== own)],
    localPaths: new Map(locked.map(({ name, path }) => [name, path])),
    environment: await environmentIn(join(root, ".venv"), folder, reader),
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

/** What comes after a `;` says which computers need the library. */
function neededNames(file: Pyproject | undefined): string[] {
  return (file?.project?.dependencies ?? [])
    .filter((written) => !written.includes(";"))
    .map(requiredName)
    .filter((name) => name !== "");
}

function requiredName(written: string): string {
  return written.trim().replace(/[^\w.-].*/s, "");
}
