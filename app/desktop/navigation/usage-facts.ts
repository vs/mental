import { isAbsolute, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import type { Language, Link, Result } from "../../host/contract.ts";
import { innermost, isInside } from "../access.ts";
import { asFailure, Failure } from "../failure.ts";
import { pythonCopy, pythonInstalled } from "../libraries/python.ts";
import type { InstalledFile } from "../libraries/reading.ts";
import {
  notInLibraries,
  rustInstalled,
  rustSource,
} from "../libraries/rust.ts";
import { dependentsOf } from "../links.ts";
import { lastLinksOf, packagesOf } from "../repository-links.ts";
import { stubsIn } from "../servers/launch.ts";
import { type WorkspaceRepository, requireTrust } from "../trust.ts";
import { requirePresent } from "../workspaces.ts";
import { namesOf } from "./copies.ts";
import { type OpenedFile, openedAt, type Surroundings } from "./places.ts";
import type { Copy, WorkspaceFacts } from "./plan-usages.ts";

/** Why usages can be missing. */
type Problems = Result<"usages.find">["problems"];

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
  // What depends on one of these can depend on the declaring one through it.
  const assumed = Array.from(
    unknown,
    (from): Link => ({ from, to: id, by: "path" }),
  );
  const links = [...last.found, ...assumed];
  const dependents = dependentsOf(links, id);
  const { installed, problems } = await copiesIn(
    able.filter(
      (each) => dependents.includes(each.id) && !unknown.has(each.id),
    ),
    await packageLookup(repository, declaring, language),
  );
  const refusals = [...refused, ...problems];
  return {
    facts: {
      links: [...links, ...beside],
      installed,
      unsearched: new Set([...unknown, ...idsOf(refusals)]),
    },
    problems: [
      ...refusals,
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
): Link[] {
  return others
    .filter(
      (each) =>
        each.id !== id &&
        (isInside(each.path, path) || isInside(path, each.path)),
    )
    .map((each) => ({ from: each.id, to: id, by: "path" }));
}

/** Where an installed package of an added repository has its file. */
async function packageLookup(
  repository: WorkspaceRepository,
  { path }: OpenedFile,
  language: Language,
): Promise<Lookup> {
  const file = join(repository.path, path);
  const listed = await packagesOf(repository, language).catch(asFailure);
  const packages = listed instanceof Failure ? [] : listed.packages;
  const holder = innermost(file, packages, (each) => each.path);
  const name = holder?.name;
  if (!holder || !name) return async () => [];
  const inPackage = relative(holder.path, file);
  if (language === "rust") {
    const wanted = { name, standard: false, local: false, file: inPackage };
    return async (each) => byName(await rustInstalled(each, wanted));
  }
  const files = namesOf(inPackage.replace(/^src\//, ""));
  return async (each) => byName(await pythonInstalled(each, { name, files }));
}

const byName = (installed: InstalledFile[]): Copy[] =>
  installed.map(({ path }) => ({ path, isSame: false }));

/** Where a repository has a library's file, whatever version it uses. */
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
    return { version, find: async () => [{ path, version }] };
  }
  const copy = await pythonCopy(repository, path);
  if (copy) {
    const { name, version } = copy;
    const files = namesOf(copy.file);
    return { version, find: (each) => pythonInstalled(each, { name, files }) };
  }
  throw new Failure({
    category: "validation",
    message: `${path} is a file of Python itself, and ty reads its own description of those instead, so it knows no usages of what is in the file. Search from a use of the name in a repository.`,
  });
}
