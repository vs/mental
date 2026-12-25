import { isAbsolute, join, relative } from "node:path";
import type { Language, Link, Result } from "../../host/contract.ts";
import { isInside } from "../access.ts";
import { asFailure, Failure } from "../failure.ts";
import { pythonCopy, pythonInstalled } from "../libraries/python.ts";
import { type RustFile, rustInstalled, rustSource } from "../libraries/rust.ts";
import { dependentsOf } from "../links.ts";
import { lastLinksOf, packagesOf } from "../repository-links.ts";
import { stubsIn } from "../servers/launch.ts";
import { type LinkedRepository, requireTrust } from "../trust.ts";
import { requirePresent } from "../workspaces.ts";
import { namesOf } from "./copies.ts";
import type { OpenedFile, Surroundings } from "./places.ts";
import type { Copy, WorkspaceFacts } from "./plan-usages.ts";

/** Why usages can be missing. */
type Problems = Result<"usages.find">["problems"];

/** The paths that a repository has the declaring file at. */
type Lookup = (repository: LinkedRepository) => Promise<string[]>;

/**
 * What says which repositories can use a name of this file, and why some of them
 * can't be asked. `surroundings` are the declaring repository's.
 */
export async function factsAbout(
  declaring: OpenedFile,
  { repository, around, caches }: Surroundings,
): Promise<{ facts: WorkspaceFacts; problems: Problems }> {
  const { path } = declaring;
  const { language } = declaring.document;
  const refused = around.flatMap((each) => {
    const refusal = refusalOf(each, language);
    return refusal ? [problemOf(each, refusal)] : [];
  });
  const speaking = around.filter(
    ({ id, languages }) =>
      languages.includes(language) &&
      !refused.some(({ repository }) => repository === id),
  );

  const isLibrary = isAbsolute(path);
  const last = isLibrary
    ? { found: [], problems: [] }
    : await lastLinksOf(speaking, language);
  const lookup = isLibrary
    ? await libraryLookup(repository, path, language, caches)
    : await packageLookup(repository, declaring, language);
  const dependents = dependentsOf(last.found, repository.id);
  const having = isLibrary
    ? speaking.filter(({ id }) => id !== repository.id)
    : speaking.filter(({ id }) => dependents.includes(id));
  const { installed, problems } = await copiesIn(having, lookup, path);
  if (isLibrary) installed.set(repository.id, [{ path, isSame: true }]);
  const refusals = [...refused, ...problems];
  const unsearched = new Set(refusals.map((each) => each.repository));
  const links = [...last.found, ...overlapping(repository, speaking)];
  const searched = new Set([
    repository.id,
    ...dependentsOf(links, repository.id),
  ]);
  return {
    facts: { links, installed, unsearched },
    problems: [
      ...refusals,
      ...last.problems.filter(
        (each) =>
          each.repository === repository.id ||
          !(searched.has(each.repository) || unsearched.has(each.repository)),
      ),
    ],
  };
}

const problemOf = (
  { id }: LinkedRepository,
  { message, command }: Failure,
): Problems[number] => ({ repository: id, message, command });

/** Where each has the file, and why some don't say. */
async function copiesIn(
  repositories: LinkedRepository[],
  lookup: Lookup,
  path: string,
) {
  const installed = new Map<string, Copy[]>();
  const problems: Problems = [];
  await Promise.all(
    repositories.map(async (each) => {
      const paths = await lookup(each).catch(asFailure);
      if (paths instanceof Failure) problems.push(problemOf(each, paths));
      else {
        installed.set(
          each.id,
          paths.map((at) => ({ path: at, isSame: at === path })),
        );
      }
    }),
  );
  return { installed, problems };
}

function refusalOf(
  repository: LinkedRepository,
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
  { id, path }: LinkedRepository,
  others: LinkedRepository[],
): Link[] {
  return others
    .filter(
      (each) =>
        each.id !== id &&
        (isInside(each.path, path) || isInside(path, each.path)),
    )
    .map((each) => ({ from: each.id, to: id, by: "path" }));
}

/** Where an installed package of a linked repository has its file. */
async function packageLookup(
  repository: LinkedRepository,
  { path }: OpenedFile,
  language: Language,
): Promise<Lookup> {
  const file = join(repository.path, path);
  const listed = await packagesOf(repository, language).catch(asFailure);
  const packages = listed instanceof Failure ? [] : listed.packages;
  const holder = packages
    .filter((each) => isInside(each.path, file))
    .sort((one, other) => other.path.length - one.path.length)[0];
  const name = holder?.name;
  if (!holder || !name) return async () => [];
  const inPackage = relative(holder.path, file);
  if (language === "rust") {
    const wanted = { name, standard: false, local: false, file: inPackage };
    return (each) => rustInstalled(each, wanted);
  }
  const files = namesOf(inPackage.replace(/^src\//, ""));
  return (each) => pythonInstalled(each, { name, files });
}

/** Where a repository has a library's file, whatever version it uses. */
async function libraryLookup(
  repository: LinkedRepository,
  path: string,
  language: Language,
  caches: string,
): Promise<Lookup> {
  if (language === "rust") {
    const wanted = rustSource(repository, path) as RustFile;
    return (each) => rustInstalled(each, wanted);
  }
  if (isInside(stubsIn(caches), path)) return async () => [path];
  const copy = await pythonCopy(repository, path);
  if (copy) {
    const { name, file } = copy;
    return (each) => pythonInstalled(each, { name, files: namesOf(file) });
  }
  throw new Failure({
    category: "validation",
    message: `${path} is a file of Python itself, and ty reads its own description of those instead, so it knows no usages of what is in the file. Search from a use of the name in a repository.`,
  });
}
