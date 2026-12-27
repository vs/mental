import { isAbsolute, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import type { Language, Result } from "../../host/contract.ts";
import { innermost, isInside } from "../access.ts";
import { asFailure, Failure } from "../failure.ts";
import { pythonCopy, pythonInstalled } from "../libraries/python.ts";
import {
  type InstalledFile,
  type LanguagePackages,
  type LocalPackage,
  type PlacedCopy,
  standing,
} from "../libraries/reading.ts";
import {
  notInLibraries,
  rustInstalled,
  rustSource,
} from "../libraries/rust.ts";
import { closestRepository, dependentsOf } from "../links.ts";
import { lastLinksOf, packagesOf } from "../repository-links.ts";
import { stubsIn } from "../servers/launch.ts";
import { type WorkspaceRepository, requireTrust } from "../trust.ts";
import { requirePresent } from "../workspaces.ts";
import { namesOf } from "./copies.ts";
import { type OpenedFile, openedAt, type Surroundings } from "./places.ts";
import type { Copy, WorkspaceFacts } from "./plan-usages.ts";

/** Why usages can be missing. */
type Problems = Result<"usages.find">["problems"];

type Uses = LanguagePackages["uses"];

/** Where a repository has the declaring file installed, once for each version. */
type Lookup = (repository: WorkspaceRepository) => Promise<Copy[]>;

/**
 * What says which repositories can use a name of this file, and why some of them
 * can't be asked. `surroundings` are the declaring repository's.
 */
export async function factsAbout(
  declaring: OpenedFile,
  surroundings: Surroundings,
): Promise<{ facts: WorkspaceFacts; problems: Problems }> {
  const { path, document } = declaring;
  const { language } = document;
  const { around } = surroundings;
  const refused = around.flatMap((each) => {
    const refusal = refusalOf(each, language);
    return refusal ? [problemOf(each, refusal)] : [];
  });
  const refusedIds = idsOf(refused);
  const able = around.filter(
    ({ id, languages }) => languages.includes(language) && !refusedIds.has(id),
  );
  const asked = { ...surroundings, able, refused };
  return isAbsolute(path)
    ? factsOfLibrary(declaring, asked)
    : factsOfRepository(declaring, asked);
}

interface Asked extends Surroundings {
  /** Those of the language that can be asked. */
  able: WorkspaceRepository[];
  refused: Problems;
}

async function factsOfLibrary(
  declaring: OpenedFile,
  { able, refused, ...surroundings }: Asked,
): ReturnType<typeof factsAbout> {
  const { id } = surroundings.repository;
  const { installed, problems } = await copiesIn(
    able.filter((each) => each.id !== id),
    await libraryLookup(declaring, surroundings),
  );
  installed.set(id, [{ path: declaring.path, isSame: true }]);
  const refusals = [...refused, ...problems];
  return {
    facts: { links: [], installed, unsearched: idsOf(refusals) },
    problems: refusals,
  };
}

async function factsOfRepository(
  declaring: OpenedFile,
  { repository, around, able, refused }: Asked,
): ReturnType<typeof factsAbout> {
  const { id } = repository;
  const { language } = declaring.document;
  const last = await lastLinksOf(around, language);
  const beside = overlapping(repository, able);
  const known = [id, ...dependentsOf([...last.found, ...beside], id)];
  const unknown = idsOf(
    [...refused, ...last.problems].filter(
      (each) => !known.includes(each.repository),
    ),
  );
  const unlinked = await withoutPathTo(
    declaring,
    repository,
    able.filter((each) => each.id !== id && !unknown.has(each.id)),
    around,
  );
  const unasked = new Set([...unknown, ...idsOf(unlinked)]);
  // What depends on one of these can depend on the declaring one through it.
  const assumed = Array.from(unasked, (from) => ({ from, to: id }));
  const links = [...last.found, ...assumed];
  const dependents = dependentsOf(links, id);
  const { installed, problems } = await copiesIn(
    able.filter(
      (each) => dependents.includes(each.id) && !unasked.has(each.id),
    ),
    language === "python"
      ? copyLookup(repository.path, declaring.path)
      : async () => [],
  );
  const refusals = [...refused, ...problems];
  return {
    facts: {
      links: [...links, ...beside],
      installed,
      unsearched: new Set([...unasked, ...idsOf(refusals)]),
    },
    problems: [
      ...refusals,
      ...unlinked,
      ...last.problems.filter(
        (each) => each.repository === id || unknown.has(each.repository),
      ),
    ],
  };
}

const idsOf = (problems: Problems) =>
  new Set(problems.map(({ repository }) => repository));

const problemOf = (
  { id }: WorkspaceRepository,
  { message, command }: Failure,
): Problems[number] => ({ repository: id, message, command });

/** Where each has the file, and why some don't say. */
async function copiesIn(repositories: WorkspaceRepository[], lookup: Lookup) {
  const installed = new Map<string, Copy[]>();
  const problems: Problems = [];
  await Promise.all(
    repositories.map(async (each) => {
      const copies = await lookup(each).catch(asFailure);
      if (copies instanceof Failure) problems.push(problemOf(each, copies));
      else installed.set(each.id, copies);
    }),
  );
  return { installed, problems };
}

/** Why its server of a language can't be asked. */
export function refusalOf(
  repository: WorkspaceRepository,
  language: Language,
): Failure | null {
  try {
    requirePresent(repository);
    const isRust = language === "rust" && repository.languages.includes("rust");
    if (isRust) requireTrust(repository);
    return null;
  } catch (error) {
    return asFailure(error);
  }
}

/** Code can use what is beside it in a folder without asking for a package. */
function overlapping(
  { id, path }: WorkspaceRepository,
  others: WorkspaceRepository[],
): WorkspaceFacts["links"] {
  return others
    .filter(
      (each) =>
        each.id !== id &&
        (isInside(each.path, path) || isInside(path, each.path)),
    )
    .map((each) => ({ from: each.id, to: id }));
}

/** The package that a file of an added repository is in. */
async function packageAround(
  file: string,
  repository: WorkspaceRepository,
  language: Language,
): Promise<LocalPackage | null> {
  const listed = await packagesOf(repository, language).catch(asFailure);
  if (listed instanceof Failure) return null;
  return innermost(file, listed.packages, (each) => each.path) ?? null;
}

/**
 * Those that have the file's package installed from elsewhere, and those that
 * use one of the same name, which can be the same code. Only a path into an
 * added repository says which code it is.
 */
async function withoutPathTo(
  declaring: OpenedFile,
  repository: WorkspaceRepository,
  repositories: WorkspaceRepository[],
  around: WorkspaceRepository[],
): Promise<Problems> {
  const { language } = declaring.document;
  const file = join(repository.path, declaring.path);
  const holder = await packageAround(file, repository, language);
  const found = await Promise.all(
    repositories.map(async (each) => {
      const listed = await packagesOf(each, language).catch(asFailure);
      if (listed instanceof Failure) return [];
      const stale = staleUse(listed.uses, file);
      if (stale) return [outOfStep(stale, each)];
      if (!holder?.name) return [];
      const { name, path } = holder;
      const named = listed.uses.filter((use) => use.name === name);
      const isKnown = named.some(
        (use) => use.path !== null && closestRepository(use.path, around),
      );
      return named.length === 0 || isKnown
        ? []
        : [unlinkedTo(name, path, each)];
    }),
  );
  return found.flat();
}

/** The use asked for from the closest folder around a file, but not had from it. */
function staleUse(uses: Uses, file: string): Uses[number] | undefined {
  const folders = uses
    .flatMap(({ path, askedPath }) => [path, askedPath])
    .filter((folder) => folder !== null);
  const closest = innermost(file, folders, (folder) => folder);
  return uses.some(({ path }) => path === closest)
    ? undefined
    : uses.find(({ askedPath }) => askedPath === closest);
}

const unlinkedTo = (
  name: string,
  path: string,
  repository: WorkspaceRepository,
): Problems[number] => ({
  repository: repository.id,
  message: `${repository.name} depends on a package named ${name}, but not by a path to ${path}, so its usages aren't searched. To include them, have it depend on that folder by path, then search again.`,
  command: null,
});

const outOfStep = (
  { name, askedPath }: Uses[number],
  repository: WorkspaceRepository,
): Problems[number] => ({
  repository: repository.id,
  message: `${repository.name} asks for ${name} from ${askedPath}, but its installed copy is from elsewhere, so its usages aren't searched. Run uv sync there, then search again.`,
  command: "uv sync",
});

/** Where uv has installed a copy of the file from a folder around it. */
function copyLookup(repository: string, path: string): Lookup {
  const parts = path.split("/");
  const files = parts.flatMap((_, start) =>
    namesOf(parts.slice(start).join("/")),
  );
  const isWanted = ({ file, localPath }: PlacedCopy) => {
    if (localPath === null) return false;
    const inFolder = relative(localPath, join(repository, path));
    return [inFolder, inFolder.replace(/^src\//, "")]
      .flatMap(namesOf)
      .includes(file);
  };
  return async (each) =>
    (await pythonInstalled(each, files, isWanted)).map(({ path }) => ({
      path,
      isSame: false,
    }));
}

/**
 * Where a repository has a library's file, whatever version it uses. A library
 * of the same name from another folder, or from none, is another one.
 */
async function libraryLookup(
  declaring: OpenedFile,
  surroundings: Surroundings,
): Promise<Lookup> {
  const { path, document } = declaring;
  const { version, find } = await libraryOf(declaring, surroundings);
  /** One of the same version can still have been edited where it is installed. */
  const isSame = async (
    repository: WorkspaceRepository,
    found: InstalledFile,
  ) => {
    if (found.path === path) return true;
    if (found.version !== version) return false;
    const file = await openedAt(
      pathToFileURL(found.path).href,
      document.language,
      { ...surroundings, repository },
    );
    return !(file instanceof Failure) && file.document.text === document.text;
  };
  return async (repository) =>
    Promise.all(
      (await find(repository)).map(async (found) => ({
        path: found.path,
        isSame: await isSame(repository, found),
      })),
    );
}

/** The version of the library that has a file, and who else has the file. */
async function libraryOf(
  { path, document }: OpenedFile,
  { repository, caches }: Surroundings,
): Promise<{
  version: string;
  find: (repository: WorkspaceRepository) => Promise<InstalledFile[]>;
}> {
  if (document.language === "rust") {
    const wanted = rustSource(repository, path);
    if (!wanted) throw notInLibraries(repository, path);
    return {
      version: wanted.version,
      find: (each) => rustInstalled(each, wanted),
    };
  }
  if (isInside(stubsIn(caches), path)) {
    const version = "ty's own";
    const found = [{ path, version }];
    return { version, find: async () => found };
  }
  const copy = await pythonCopy(repository, path);
  if (copy) {
    const { name, version, writtenPath } = copy;
    const localPath = writtenPath && (await standing(writtenPath));
    const files = namesOf(copy.file);
    return {
      version,
      find: (each) =>
        pythonInstalled(
          each,
          files,
          (found) => found.name === name && found.localPath === localPath,
        ),
    };
  }
  throw new Failure({
    category: "validation",
    message: `${path} is a file of Python itself, and ty reads its own description of those instead, so it knows no usages of what is in the file. Search from a use of the name in a repository.`,
  });
}
