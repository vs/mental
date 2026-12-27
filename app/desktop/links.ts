import type { Link, Repository } from "../host/contract.ts";
import { innermost } from "./access.ts";
import type { LocalPackage } from "./libraries/reading.ts";

export interface RepositoryFacts {
  repository: Repository;
  /** Also those of other repositories that its files describe. */
  packages: LocalPackage[];
}

/**
 * The links between repositories, sorted, at most one from each to another. A
 * package is of the repository closest to its folder.
 */
export function findLinks(facts: RepositoryFacts[]): Link[] {
  const repositories = facts.map(({ repository }) => repository);
  const closest = (path: string | null) =>
    path === null ? null : closestRepository(path, repositories);
  const owned = facts.flatMap(({ repository, packages }) =>
    packages
      .filter(({ path }) => closest(path) === repository)
      .map((each) => ({ ...each, owner: repository.id })),
  );

  const found = new Map<string, Link>();
  for (const { owner: from, needs } of owned) {
    for (const { path } of needs) {
      const to = closest(path)?.id;
      if (to && to !== from) found.set(`${from} ${to}`, { from, to });
    }
  }
  return [...found]
    .sort(([one], [other]) => (one < other ? -1 : 1))
    .map(([, link]) => link);
}

/** Every repository that depends on one, also through others, nearest first. */
export function dependentsOf(links: Link[], repository: string): string[] {
  const reached = new Set([repository]);
  for (const each of reached) {
    const direct = links.filter(({ to }) => to === each);
    for (const from of direct.map(({ from }) => from).sort()) reached.add(from);
  }
  reached.delete(repository);
  return [...reached];
}

/** The innermost repository around a canonical path. */
export function closestRepository<Known extends Repository>(
  path: string,
  repositories: Known[],
): Known | null {
  return innermost(path, repositories, (each) => each.path) ?? null;
}
