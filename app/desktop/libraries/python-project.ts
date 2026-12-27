import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { filePath } from "../../host/contract.ts";
import { isInside } from "../access.ts";
import { asFailure, Failure } from "../failure.ts";
import { type Environment, environmentIn } from "./python-environment.ts";
import type { Reader } from "./reading.ts";

const requirements = z.array(z.string()).default([]);

const source = z.object({ path: filePath.optional() });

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
          /** A list has a source for each kind of computer. */
          sources: z
            .record(z.string(), z.union([source, z.array(source)]))
            .default({}),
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
  /** Left out when the root is the only member. */
  manifest: z
    .object({ members: z.array(z.string()).default([]) })
    .default({ members: [] }),
  package: z
    .array(
      z.object({
        name: z.string(),
        source: z.object({
          editable: filePath.optional(),
          directory: filePath.optional(),
          virtual: filePath.optional(),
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
  /** Whether it is a uv project, or a workspace, that no `uv.lock` has. */
  lacksLock: boolean;
  /** The names of the libraries the repository needs on every computer. */
  needed: string[];
  /** The names of all the libraries the repository itself asks for. */
  direct: string[];
  /** All that `uv.lock` has for its own packages, by name, if there is one. */
  locked: string[] | undefined;
  /** The repository's own package, and those that `uv.lock` has in folders. */
  packages: PythonPackage[];
  /** Where `uv.lock`, or without it the project, has libraries, by name. */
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
  const inFolders = (lock?.package ?? []).flatMap((each) => {
    const path = localFolder(each, root);
    if (path === undefined) return [];
    return [{ name: each.name, path, needs: lockedNames(each) }];
  });
  const lockedHere = inFolders.find(({ path }) => path === folder);
  const own = lockedHere ?? {
    name: pyproject?.project?.name,
    path: folder,
    needs: declaredNames(pyproject),
  };
  const packages = [own, ...inFolders.filter((each) => each !== own)];
  const ownNeeds = packages
    .filter(({ path }) => isInside(folder, path))
    .flatMap(({ needs }) => needs);
  return {
    folder,
    root,
    lacksLock:
      !lock && Boolean(pyproject?.project ?? pyproject?.tool?.uv?.workspace),
    needed: neededNames(pyproject),
    direct: own.needs,
    locked: lock && withTheirNeeds(ownNeeds, lock),
    packages,
    localPaths: new Map([
      ...(lockedHere ? [] : declaredPaths(folder, pyproject)),
      ...inFolders.map(({ name, path }) => [name, path] as const),
    ]),
    environment: await environmentIn(join(root, ".venv"), folder, reader),
  };
}

/** The folder with the `uv.lock` and `.venv` of a Python repository. */
export async function pythonRoot(
  folder: string,
  reader: Reader,
): Promise<string> {
  const pyproject = await readPyproject(folder, reader);
  return (await rootOf(folder, pyproject, reader)).root;
}

/**
 * The root by the rule of `pythonRoot`, for a library's file that is open. It
 * stays open while one of the project's files can't be read: that doesn't rule
 * out that the repository is a member.
 */
export async function pythonRootOfOpenFile(
  folder: string,
  reader: Reader,
): Promise<string> {
  const pyprojectIn = (each: string) =>
    readPyproject(each, reader).catch(asFailure);
  const own = await pyprojectIn(folder);
  const root = await workspaceAround(
    folder,
    own instanceof Failure ? undefined : own,
    pyprojectIn,
  );
  if (root === undefined) return folder;
  const lock = await readLock(root, reader).catch(asFailure);
  const canBeMember = lock instanceof Failure || isMember(folder, root, lock);
  return canBeMember ? root : folder;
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
  const root = await workspaceAround(folder, pyproject, (each) =>
    readPyproject(each, reader),
  );
  if (root !== undefined) {
    const lock = await readLock(root, reader);
    if (isMember(folder, root, lock)) return { root, lock };
  }
  return { root: folder, lock: await readLock(folder, reader) };
}

/** The nearest folder around that has a uv workspace, or can have one. */
async function workspaceAround(
  folder: string,
  pyproject: Pyproject | undefined,
  pyprojectIn: (folder: string) => Promise<Pyproject | Failure | undefined>,
): Promise<string | undefined> {
  if (pyproject?.tool?.uv?.workspace) return undefined;
  const around = dirname(folder);
  if (around === folder) return undefined;
  const read = await pyprojectIn(around);
  return read instanceof Failure || read?.tool?.uv?.workspace
    ? around
    : workspaceAround(around, read, pyprojectIn);
}

function readLock(root: string, reader: Reader): Promise<Lock | undefined> {
  return reader.toml(join(root, "uv.lock"), lockFile);
}

function readPyproject(
  folder: string,
  reader: Reader,
): Promise<Pyproject | undefined> {
  return reader.toml(join(folder, "pyproject.toml"), pyprojectFile);
}

/** What a member depends on is locked with its folder too. */
function isMember(
  folder: string,
  root: string,
  lock: Lock | undefined,
): boolean {
  if (!lock) return false;
  const locked = lock.package.find(
    (each) => localFolder(each, root) === folder,
  );
  return locked !== undefined && lock.manifest.members.includes(locked.name);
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

/** Two versions of a library can be locked, each with its own needs. */
function withTheirNeeds(names: string[], lock: Lock): string[] {
  const byName = Map.groupBy(lock.package, ({ name }) => name);
  const reached = new Set(names.map(normalized));
  for (const name of reached) {
    for (const each of byName.get(name) ?? []) {
      for (const need of lockedNames(each)) reached.add(need);
    }
  }
  return [...reached];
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

function declaredPaths(folder: string, file: Pyproject | undefined) {
  return Object.entries(file?.tool?.uv?.sources ?? {}).flatMap(
    ([name, sources]) =>
      [sources]
        .flat()
        .flatMap(({ path }) => path ?? [])
        .map((path) => [normalized(name), resolve(folder, path)] as const),
  );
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

/** As PyPI compares names. */
export function normalized(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, "-");
}
