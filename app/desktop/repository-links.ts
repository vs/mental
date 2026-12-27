import type { Language, Links } from "../host/contract.ts";
import { asFailure } from "./failure.ts";
import { pythonPackages } from "./libraries/python.ts";
import { normalized } from "./libraries/python-project.ts";
import type { LanguagePackages } from "./libraries/reading.ts";
import { rustPackages } from "./libraries/rust.ts";
import { answerWithin } from "./limit.ts";
import { findLinks, type RepositoryFacts } from "./links.ts";
import type { WorkspaceRepository } from "./trust.ts";

const packagesIn = { python: pythonPackages, rust: rustPackages };

/** Longer than Cargo's own, which says more. */
const LIMIT_MS = 25_000;

/**
 * The links between repositories. What can't be read in one of them, in time,
 * is a problem of that one alone.
 */
export function linksOf(
  repositories: WorkspaceRepository[],
  limitMs = LIMIT_MS,
): Promise<Links> {
  return linksFrom(repositories, readableLanguages, (repository, language) =>
    readPackages(repository, language, limitMs),
  );
}

/**
 * The links by packages of one language, as `linksOf` last found them. What a
 * repository that can't be read has counts as one package of its own name.
 */
export function lastLinksOf(
  repositories: WorkspaceRepository[],
  language: Language,
): Promise<Links> {
  return linksFrom(
    repositories,
    ({ languages, state }) =>
      state === "missing" || languages.includes(language) ? [language] : [],
    async (repository) => {
      const { name, path, state } = repository;
      const known = language === "python" ? normalized(name) : name;
      const unread = [{ name: known, path, needs: [] }];
      const isReadable =
        state === "present" && readableLanguages(repository).includes(language);
      if (!isReadable) return { packages: unread, problems: [] };
      return packagesOf(repository, language).catch((error: unknown) => ({
        packages: unread,
        problems: [asFailure(error)],
      }));
    },
  );
}

async function linksFrom(
  repositories: WorkspaceRepository[],
  languagesOf: (repository: WorkspaceRepository) => Language[],
  read: typeof packagesOf,
): Promise<Links> {
  const facts = await Promise.all(
    repositories.map((repository) =>
      factsOf(repository, languagesOf(repository), read),
    ),
  );
  return {
    found: findLinks(facts.map((each) => each.facts)),
    problems: facts.flatMap(({ problems }) => problems),
  };
}

/** The newest read of each repository's packages that has ended, or the first. */
const lastReads = new Map<
  string,
  { number: number; packages: Promise<LanguagePackages> }
>();
let reads = 0;

/**
 * What the links last found, which the page asks for again when a file changes
 * them. Reading it here can take Cargo seconds.
 */
export function packagesOf(
  repository: WorkspaceRepository,
  language: Language,
): Promise<LanguagePackages> {
  return (
    lastReads.get(keyOf(repository, language))?.packages ??
    readPackages(repository, language, LIMIT_MS)
  );
}

function readPackages(
  repository: WorkspaceRepository,
  language: Language,
  limitMs: number,
): Promise<LanguagePackages> {
  const key = keyOf(repository, language);
  const packages = answerWithin(limitMs, filesAreSlow, () =>
    packagesIn[language](repository),
  );
  reads += 1;
  const read = { number: reads, packages };
  const keep = () => {
    const last = lastReads.get(key);
    if (!last || last.number < read.number) lastReads.set(key, read);
  };
  if (!lastReads.has(key)) keep();
  packages.then(keep, keep);
  return packages;
}

const keyOf = ({ id, path }: WorkspaceRepository, language: Language) =>
  `${language} ${id} ${path}`;

/** Cargo, which says what is in a Rust repository, runs only in a trusted one. */
export function readableLanguages({
  languages,
  trusted,
}: WorkspaceRepository): Language[] {
  return languages.filter((each) => each !== "rust" || trusted);
}

async function factsOf(
  repository: WorkspaceRepository,
  languages: Language[],
  read: typeof packagesOf,
): Promise<{ facts: RepositoryFacts; problems: Links["problems"] }> {
  const { id, name } = repository;
  const found = await Promise.all(
    languages.map(async (language) => {
      const { packages, problems } = await orProblem(
        read(repository, language),
      );
      return {
        packages: packages.map((each) => ({ ...each, language })),
        problems,
      };
    }),
  );
  return {
    facts: { repository, packages: found.flatMap(({ packages }) => packages) },
    problems: found
      .flatMap(({ problems }) => problems)
      .map(({ message, command }) => ({
        repository: id,
        message: `Some links of ${name} can be missing: ${message}`,
        command,
      })),
  };
}

async function orProblem(
  read: Promise<LanguagePackages>,
): Promise<LanguagePackages> {
  try {
    return await read;
  } catch (error) {
    return { packages: [], problems: [asFailure(error)] };
  }
}

const filesAreSlow = (limit: string) =>
  `reading its files took longer than ${limit}. Connect a network volume or a disk that doesn't answer again, or eject it.`;
