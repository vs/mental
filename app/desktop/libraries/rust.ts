import { lstat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { z } from "zod";
import type { HostError, Library } from "../../host/contract.ts";
import { innermost, isInside } from "../access.ts";
import { asFailure, Failure } from "../failure.ts";
import { absolutePath } from "../files/absolute-path.ts";
import { LIST_LIMIT_MS, listFiles } from "../files/tree.ts";
import { runTrusted, type WorkspaceRepository } from "../trust.ts";
import { cargoMessage } from "./cargo-message.ts";
import { foldersAroundHome, identityOf } from "./home.ts";
import {
  canonicalPath,
  filesIn,
  type InstalledFile,
  jsonText,
  type LanguageLibraries,
  type LanguagePackages,
  type Need,
  standing,
  Unlisted,
  unlessMissing,
} from "./reading.ts";

const CARGO_LIMIT_MS = 20_000;
const RUSTC_LIMIT_MS = 5_000;

/** Where Cargo and rustup keep the sources of libraries. */
const IN_LIBRARIES =
  /\/registry\/src\/|\/git\/checkouts\/|\/lib\/rustlib\/src\/rust\//;

/** The name of a folder in the list of libraries. */
const word = z.string().regex(/^[^\s/]+$/, "Expected one word");

const cargoMetadataText = jsonText.pipe(
  z
    .object({
      packages: z.array(
        z.object({
          id: z.string(),
          name: word,
          version: word,
          /** `null` for a package that is used from its own folder. */
          source: z.string().nullable(),
          manifest_path: absolutePath,
        }),
      ),
      workspace_members: z.array(z.string()),
      resolve: z.object({
        nodes: z.array(
          z.object({
            id: z.string(),
            deps: z.array(z.object({ pkg: z.string() })),
          }),
        ),
      }),
    })
    .refine(({ packages, workspace_members, resolve: { nodes } }) => {
      const described = new Set(packages.map(({ id }) => id));
      const resolved = new Set(nodes.map(({ id }) => id));
      const named = nodes.flatMap(({ deps }) => deps.map(({ pkg }) => pkg));
      return [...workspace_members, ...named].every(
        (id) => described.has(id) && resolved.has(id),
      );
    }, "Expected a package for each ID"),
);

type CargoMetadata = z.infer<typeof cargoMetadataText>;

interface Source
  extends Pick<Library, "name" | "version" | "direct" | "standard" | "root"> {
  /** Whether it's used from its own folder. */
  local: boolean;
}

/** The libraries in the last list that worked, by repository. */
const lastSources = new Map<string, Source[]>();

export async function rustLibraries(
  repository: WorkspaceRepository,
  signal: AbortSignal,
): Promise<LanguageLibraries> {
  const { sources, unlisted, problems } = await sourcesOf(repository);
  const listed = await Promise.all(
    sources.map((source) =>
      unlisted.unlessFailed(nameOf(source), async () => {
        const { local, ...library } = source;
        const { root } = library;
        return {
          ...library,
          files: local
            ? await listFiles({ path: root }, LIST_LIMIT_MS, signal)
            : await filesIn(root, [".git"], signal),
          localPath: local ? root : null,
        };
      }),
    ),
  );
  return {
    found: listed.filter((library) => library !== undefined),
    problems: [...problems, ...unlisted.problems()],
  };
}

/**
 * The canonical path of a file in a library's folder, or of one that is gone;
 * `undefined` for a path that can't be a library's. While a library's folder
 * can't be told, any path can be in it, so that failure is thrown. Cargo runs
 * only for a file outside the folders last listed, so an open file stays while a
 * manifest is written.
 */
export async function rustLibraryFile(
  repository: WorkspaceRepository,
  path: string,
): Promise<string | undefined> {
  if (!repository.languages.includes("rust") || !repository.trusted) {
    return undefined;
  }
  const holds = (sources: Source[], file: string) =>
    sources.some(({ root }) => isInside(root, file));
  let sources = lastSources.get(keyOf(repository)) ?? [];
  let failures: Failure[] = [];
  if (!holds(sources, path)) {
    const found = await sourcesOf(repository);
    sources = found.sources;
    failures = [...found.unlisted.failures, ...found.problems];
  }
  if (holds(sources, path)) {
    const canonical = await canonicalPath(path);
    if (canonical === undefined) return path;
    return holds(sources, canonical) ? canonical : undefined;
  }
  const unknown = failures.find(({ category }) => category === "unavailable");
  if (unknown) throw unknown;
  if (!IN_LIBRARIES.test(path)) return undefined;
  throw notInLibraries(repository, path);
}

/** Why a file that a library had can't be used: the libraries are others now. */
export function notInLibraries(
  repository: WorkspaceRepository,
  path: string,
): Failure {
  return new Failure({
    category: "not-found",
    message: `${path} isn't a file that the libraries of ${repository.path} have now. Open the one you need from the list of them.`,
  });
}

/** A file of a library, by the library and the file's path in its folder. */
export interface RustFile
  extends Pick<Source, "name" | "version" | "standard"> {
  /** The library's folder, if it's used from its own. */
  localPath: string | null;
  file: string;
}

/**
 * The library that has a file which `rustLibraryFile` found, `null` once a
 * newer list has replaced the one it was found in.
 */
export function rustSource(
  repository: WorkspaceRepository,
  path: string,
): RustFile | null {
  const sources = lastSources.get(keyOf(repository)) ?? [];
  const holder = innermost(path, sources, ({ root }) => root);
  if (!holder) return null;
  const { name, version, standard, local, root } = holder;
  const localPath = local ? root : null;
  return { name, version, standard, localPath, file: relative(root, path) };
}

/** The same file in each version of the library that the repository uses. */
export async function rustInstalled(
  repository: WorkspaceRepository,
  { name, standard, localPath, file }: Omit<RustFile, "version">,
): Promise<InstalledFile[]> {
  const { sources, problems } = await sourcesOf(repository);
  const [first] = problems;
  if (standard && first) {
    const { message, command } = first;
    throw new Failure({ category: "not-found", message }, command);
  }
  const found = sources
    .filter((each) => each.standard === standard)
    .filter((each) => (each.local ? each.root : null) === localPath)
    .filter((each) => standard || each.name === name)
    .map(async ({ root, version }) => {
      const path = await canonicalPath(join(root, file));
      return path === undefined ? [] : [{ path, version }];
    });
  return (await Promise.all(found)).flat();
}

function keyOf({ id, path }: WorkspaceRepository): string {
  return `${id} ${path}`;
}

/** Without a standard library, there is a problem beside the crates. */
async function sourcesOf(repository: WorkspaceRepository): Promise<{
  sources: Source[];
  unlisted: Unlisted;
  problems: Failure[];
}> {
  const crates = await cratesOf(repository);
  const standard = await standardLibraryOf(repository).catch(asFailure);
  const isFound = !(standard instanceof Failure);
  const unlisted = new Unlisted();
  const aroundHome = await foldersAroundHome();
  const located = await Promise.all(
    [...crates, ...(isFound ? [standard] : [])].map((source) =>
      unlisted.unlessFailed(nameOf(source), async () => ({
        ...source,
        root: await libraryRoot(source.root, aroundHome),
      })),
    ),
  );
  const sources = located.filter((source) => source !== undefined);
  lastSources.set(keyOf(repository), sources);
  return { sources, unlisted, problems: isFound ? [] : [standard] };
}

function nameOf({ name, version }: Source): string {
  return `${name} ${version}`;
}

/**
 * The canonical path of a library's folder, or of one that is gone. A
 * repository's files name it, and every file in it opens, so the user's home
 * folder is never all in one.
 */
async function libraryRoot(
  folder: string,
  aroundHome: Set<string | undefined>,
): Promise<string> {
  const root = await canonicalPath(folder);
  const identity = await identityOf(root ?? folder);
  if (identity === undefined) return folder;
  if (root === undefined) {
    throw new Failure({
      category: "validation",
      message: `${folder} has no path without symbolic links, so the app can't tell what its files lead to. Name the library by the usual path of its folder.`,
    });
  }
  if (!aroundHome.has(identity)) return root;
  throw new Failure({
    category: "validation",
    message: `${root} takes in your whole home folder, so the app doesn't list it as a library. Keep the library in a folder of its own, and correct the path that leads to it.`,
  });
}

/** The packages Cargo uses from a folder there or near, and what they need. */
export async function rustPackages(
  repository: WorkspaceRepository,
): Promise<LanguagePackages> {
  const metadata = await cargoMetadata(repository);
  const { packages, resolve } = metadata;
  const described = new Map(
    await Promise.all(
      packages.map(async ({ id, name, source, manifest_path }) => {
        const folder = dirname(manifest_path);
        const path = source === null ? await standing(folder) : null;
        return [id, { name, path } satisfies Need] as const;
      }),
    ),
  );
  const packageOf = (id: string) => described.get(id) as Need;
  return {
    packages: resolve.nodes.flatMap(({ id, deps }) => {
      const { name, path } = packageOf(id);
      if (path === null) return [];
      return [{ name, path, needs: deps.map(({ pkg }) => packageOf(pkg)) }];
    }),
    uses: [...neededIn(repository, metadata).needed]
      .map(packageOf)
      .map((need) => ({ ...need, askedPath: need.path })),
    problems: [],
  };
}

/** What the packages in the repository's folder need, themselves left out. */
async function cratesOf(repository: WorkspaceRepository): Promise<Source[]> {
  const metadata = await cargoMetadata(repository);
  const { direct, needed } = neededIn(repository, metadata);
  return metadata.packages
    .filter(({ id }) => needed.has(id))
    .map(({ id, name, version, source, manifest_path }) => ({
      name,
      version,
      direct: direct.has(id),
      standard: false,
      local: source === null,
      root: dirname(manifest_path),
    }));
}

/** The IDs of those packages, and which of them are needed directly. */
function neededIn(
  { path }: WorkspaceRepository,
  { packages, workspace_members, resolve }: CargoMetadata,
): { direct: Set<string>; needed: Set<string> } {
  const folders = new Map(
    packages.map(({ id, manifest_path }) => [id, dirname(manifest_path)]),
  );
  const own = new Set(
    workspace_members.filter((id) => isInside(path, folders.get(id) as string)),
  );
  const needs = new Map(
    resolve.nodes.map(({ id, deps }) => [id, deps.map(({ pkg }) => pkg)]),
  );
  const needsOf = (id: string) => needs.get(id) as string[];
  const direct = new Set([...own].flatMap(needsOf));
  const needed = new Set(own);
  for (const id of needed) for (const need of needsOf(id)) needed.add(need);
  for (const id of own) needed.delete(id);
  return { direct, needed };
}

/** Neither downloads anything nor changes a file of the repository. */
export async function cargoMetadata(
  repository: WorkspaceRepository,
  timeoutMs = CARGO_LIMIT_MS,
): Promise<CargoMetadata> {
  const { code, stdout, stderr } = await runTrusted(
    repository,
    "cargo",
    ["metadata", "--format-version", "1", "--locked", "--offline"],
    timeoutMs,
  );
  if (code !== 0) {
    const [error, command] = await whyCargoFailed(repository.path, stderr);
    throw new Failure(error, command, cargoMessage(stderr));
  }
  const read = cargoMetadataText.safeParse(stdout);
  if (read.success) return read.data;
  const issue = read.error.issues[0] as z.core.$ZodIssue;
  throw new Failure({
    category: "unavailable",
    message: `Cargo describes the libraries of ${repository.path} in a way the app can't read, at ${issue.path.join(".") || "the start"}: ${issue.message}. Install a newer Rust toolchain or a newer version of the app.`,
  });
}

/** What Cargo's words come down to, and the command that solves it. */
async function whyCargoFailed(
  folder: string,
  stderr: string,
): Promise<[error: HostError, command: string]> {
  const [, lock] =
    /^error: .*lock file (\/[^\0\n]*\/Cargo\.lock) .*--locked/m.exec(stderr) ??
    [];
  if (lock !== undefined) {
    return (await unlessMissing(lock, lstat(lock)))
      ? [
          {
            category: "check-failed",
            message: `${lock} doesn't match what the Cargo.toml files ask for. Run cargo fetch in ${folder} to update it.`,
          },
          "cargo fetch",
        ]
      : [
          {
            category: "check-failed",
            message: `${dirname(lock)} has no Cargo.lock, which says the versions of its libraries. Run cargo generate-lockfile there.`,
          },
          "cargo generate-lockfile",
        ];
  }
  const missesFolder = /^location searched: \//m.test(stderr);
  if (!missesFolder && /--offline|offline mode/.test(stderr)) {
    return [
      {
        category: "unavailable",
        message: `Some libraries of ${folder} aren't downloaded. Run cargo fetch there.`,
      },
      "cargo fetch",
    ];
  }
  if (/^error: toolchain '.*' is not installed/m.test(stderr)) {
    return [
      {
        category: "unavailable",
        message: `The Rust toolchain that ${folder} asks for isn't installed. Run rustup toolchain install there.`,
      },
      "rustup toolchain install",
    ];
  }
  return [
    {
      category: "unavailable",
      message: `Cargo can't list the libraries of ${folder}. Run cargo tree --locked --offline there to see why, then correct what it names.`,
    },
    "cargo tree --locked --offline",
  ];
}

async function standardLibraryOf(
  repository: WorkspaceRepository,
): Promise<Source> {
  const { path } = repository;
  const [sysroot, version] = await Promise.all([
    askRustc(repository, ["--print", "sysroot"], /^(\/[^\0\n]*)\n$/),
    askRustc(repository, ["--version"], /^rustc ([^\s/]+)/),
  ]);
  const root = await canonicalPath(
    join(sysroot, "lib/rustlib/src/rust/library"),
  );
  if (root !== undefined) {
    return {
      name: "Rust",
      version,
      direct: false,
      standard: true,
      local: false,
      root,
    };
  }
  throw new Failure(
    {
      category: "not-found",
      message: `The Rust toolchain of ${path} has no sources of the standard library, so it isn't listed. Run rustup component add rust-src there.`,
    },
    "rustup component add rust-src",
  );
}

async function askRustc(
  repository: WorkspaceRepository,
  args: string[],
  expected: RegExp,
): Promise<string> {
  const { code, stdout } = await runTrusted(
    repository,
    "rustc",
    args,
    RUSTC_LIMIT_MS,
  );
  const [, answer] = expected.exec(stdout) ?? [];
  if (code === 0 && answer !== undefined) return answer;
  const command = ["rustc", ...args].join(" ");
  throw new Failure(
    {
      category: "unavailable",
      message: `rustc doesn't say where the standard library of ${repository.path} is, so it isn't listed. Run ${command} there to see why.`,
    },
    command,
  );
}
