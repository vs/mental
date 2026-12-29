import { isAbsolute } from "node:path";
import type { Link, Place, Usage } from "../../host/contract.ts";
import { dependentsOf } from "../links.ts";

/** A repository's own file of the package that a declaration is in. */
export interface Copy {
  /** Absolute. */
  path: string;
  /** Whether the declaration is at the same place in it. */
  isSame: boolean;
}

export interface WorkspaceFacts {
  /** Those of the declaration's language. */
  links: Link[];
  /** By repository, and more than one where it has several versions. */
  installed: ReadonlyMap<string, Copy[]>;
  /** The repositories that can't be asked. */
  unsearched: ReadonlySet<string>;
}

/** Which repository's server to ask for usages, and at which file. */
export interface UsageQuestion {
  repository: string;
  file: Pick<Place, "repository" | "path">;
  /** Unless it is exact, the declaration is looked for in the file by name. */
  match: Usage["match"];
}

/**
 * Asks the declaring repository first. An added repository's name can be used in
 * what depends on it: at the declaring file itself, unless a copy is installed
 * there. A library's can be used in each repository that has the library.
 */
export function planUsages(
  { repository, path }: Place,
  { links, installed, unsearched }: WorkspaceFacts,
): UsageQuestion[] {
  const isLibrary = isAbsolute(path);
  const others = isLibrary
    ? [...installed.keys()].filter((each) => each !== repository)
    : dependentsOf(links, repository);
  return [repository, ...others]
    .filter((each) => !unsearched.has(each))
    .flatMap((each) => {
      const copies = installed.get(each) ?? [];
      if (!isLibrary && copies.length === 0) {
        return [
          { repository: each, file: { repository, path }, match: "exact" },
        ];
      }
      return copies.map((copy) => ({
        repository: each,
        file: { repository: each, path: copy.path },
        match: isLibrary ? (copy.isSame ? "exact" : "name") : "copy",
      }));
    });
}
