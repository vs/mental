import type { Libraries, Library } from "../../host/contract.ts";
import { asFailure } from "../failure.ts";
import type { WorkspaceRepository } from "../trust.ts";
import { pythonLibraries, pythonLibraryFile } from "./python.ts";
import { normalized } from "./python-project.ts";
import type { LanguageLibraries } from "./reading.ts";
import { rustLibraries, rustLibraryFile } from "./rust.ts";

/** What can't be read in the repository is a problem, never an error. */
export async function librariesOf(
  repository: WorkspaceRepository,
  signal: AbortSignal,
): Promise<Libraries> {
  const { languages, path, trusted } = repository;
  const [python, rust] = await Promise.all([
    languages.includes("python")
      ? orProblem(pythonLibraries(path, signal))
      : none,
    languages.includes("rust")
      ? orProblem(rustLibraries(repository, signal))
      : none,
  ]);
  return {
    found: [...python.found, ...rust.found].sort(byName),
    problems: [
      { problems: python.problems, asksTrust: false },
      { problems: rust.problems, asksTrust: !trusted },
    ].flatMap(({ problems, asksTrust }) =>
      problems.map(({ message, command, cargoMessage = null }) => ({
        message,
        command,
        asksTrust,
        cargoMessage,
      })),
    ),
  };
}

/**
 * The canonical path of a file in a library of the repository, or of one that
 * is gone; `undefined` for a path that can't be a library's.
 */
export async function libraryFile(
  repository: WorkspaceRepository,
  path: string,
): Promise<string | undefined> {
  const refusals: unknown[] = [];
  for (const find of [pythonLibraryFile, rustLibraryFile]) {
    try {
      const file = await find(repository, path);
      if (file !== undefined) return file;
    } catch (error) {
      refusals.push(error);
    }
  }
  if (refusals.length > 0) throw refusals[0];
  return undefined;
}

const none: LanguageLibraries = { found: [], problems: [] };

async function orProblem(
  listed: Promise<LanguageLibraries>,
): Promise<LanguageLibraries> {
  try {
    return await listed;
  } catch (error) {
    return { found: [], problems: [asFailure(error)] };
  }
}

function byName(one: Library, other: Library): number {
  return sortKey(one) < sortKey(other) ? -1 : 1;
}

function sortKey({ name, version, standard, root }: Library): string {
  return `${standard ? 1 : 0} ${normalized(name)} ${version} ${root}`;
}
