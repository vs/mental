import type { Link, Repository } from "../host/contract.ts";
import { isInside } from "./access.ts";
import type { LocalPackage } from "./libraries/reading.ts";

export interface RepositoryFacts {
  repository: Repository;
  /** Also those of other repositories that its files describe. */
  packages: (LocalPackage & { language: string })[];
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
  const ownersOf = (language: string, name: string) =>
    owned
      .filter((each) => each.language === language && each.name === name)
      .map(({ owner }) => owner);

  const found = new Map<string, Link>();
  const add = (link: Link) => {
    const pair = `${link.from} ${link.to}`;
    if (link.from === link.to || found.get(pair)?.by === "path") return;
    found.set(pair, link);
  };
  for (const { owner: from, language, needs } of owned) {
    for (const { name, path } of needs) {
      const holder = closest(path);
      if (holder) {
        add({ from, to: holder.id, by: "path" });
        continue;
      }
      const owners = ownersOf(language, name);
      if (owners.includes(from)) continue;
      for (const to of owners) add({ from, to, by: "name" });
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
export function closestRepository(
  path: string,
  repositories: Repository[],
): Repository | null {
  return repositories
    .filter((each) => isInside(each.path, path))
    .reduce<Repository | null>(
      (closest, each) =>
        closest && closest.path.length > each.path.length ? closest : each,
      null,
    );
}
