import type { Language, Links } from "../host/contract.ts";
import { asFailure } from "./failure.ts";
import { pythonPackages } from "./libraries/python.ts";
import type { LanguagePackages } from "./libraries/reading.ts";
import { rustPackages } from "./libraries/rust.ts";
import { answerWithin } from "./limit.ts";
import { findLinks, type RepositoryFacts } from "./links.ts";
import type { LinkedRepository } from "./trust.ts";

export const packagesIn = { python: pythonPackages, rust: rustPackages };

/**
 * The links between repositories. What can't be read in one of them, in time,
 * is a problem of that one alone. The limit is longer than Cargo's own, which
 * says more.
 */
export async function linksOf(
  repositories: LinkedRepository[],
  limitMs = 25_000,
): Promise<Links> {
  const read = await Promise.all(
    repositories.map((repository) => factsOf(repository, limitMs)),
  );
  return {
    found: findLinks(read.map(({ facts }) => facts)),
    problems: read.flatMap(({ problems }) => problems),
  };
}

/** Cargo, which says what is in a Rust repository, runs only in a trusted one. */
export function readableLanguages({
  languages,
  trusted,
}: LinkedRepository): Language[] {
  return languages.filter((each) => each !== "rust" || trusted);
}

async function factsOf(
  repository: LinkedRepository,
  limitMs: number,
): Promise<{ facts: RepositoryFacts; problems: Links["problems"] }> {
  const { id, name } = repository;
  const read = await Promise.all(
    readableLanguages(repository).map(async (language) => {
      const { packages, problems } = await orProblem(
        answerWithin(limitMs, filesAreSlow, () =>
          packagesIn[language](repository),
        ),
      );
      return {
        packages: packages.map((each) => ({ ...each, language })),
        problems,
      };
    }),
  );
  return {
    facts: { repository, packages: read.flatMap(({ packages }) => packages) },
    problems: read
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
